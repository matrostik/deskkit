import CryptoKit
import Foundation

// Decides whether text was typed in the wrong keyboard layout. It knows nothing about macOS, so it can be tested
// with made-up layouts and dictionaries. The macOS twin of windows-layout-decider.cs: change both together.
// tests/layout-decider.test.js runs the same cases against each.

// One key press, independent of the keyboard layout. The key code is the macOS virtual key code of the physical key.
struct TypedKey {
  var keyCode: Int
  var shift: Bool
  var caps: Bool
}

final class TypedWord {
  var keys: [TypedKey] = []
  var unknown = false // The screen may show something other than these keys, so leave the word alone.
  var forced = false  // Converted with the hotkey: do not automatically change it again.

  func copy() -> TypedWord {
    let copy = TypedWord()
    copy.keys = keys
    copy.unknown = unknown
    copy.forced = forced
    return copy
  }
}

protocol LanguageLayout: AnyObject {
  // The characters a key types, or "" for none. A dead key waits for the next key before it types anything.
  func render(_ key: TypedKey) -> (text: String, isDeadKey: Bool)
  var hasDictionary: Bool { get }
  func isWord(_ text: String) -> Bool
}

// Replace the last `oldText.count` characters with `newText`. Neither includes the final space.
final class LayoutFixPlan {
  let from: LanguageLayout
  let to: LanguageLayout
  var oldText: String
  var newText: String
  let word: String  // The word that triggered the fix, as it appeared.
  var wordCount: Int // How many of the last words are replaced.

  init(from: LanguageLayout, to: LanguageLayout, oldText: String, newText: String, word: String, wordCount: Int) {
    self.from = from
    self.to = to
    self.oldText = oldText
    self.newText = newText
    self.word = word
    self.wordCount = wordCount
  }
}

// Words whose fix was undone. Keeps only fingerprints, so that no typed text stays in memory for long.
final class UndoneWords {
  private let key = SymmetricKey(size: .bits256) // Random for each run.
  private var fingerprints = Set<Data>()
  private let lock = NSLock()

  private func fingerprint(_ word: String) -> Data {
    Data(HMAC<SHA256>.authenticationCode(for: Data(word.utf8), using: key))
  }

  func add(_ word: String) {
    lock.lock()
    defer { lock.unlock() }
    fingerprints.insert(fingerprint(word))
  }

  func contains(_ word: String) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return !fingerprints.isEmpty && fingerprints.contains(fingerprint(word))
  }
}

enum LayoutDecider {
  // In shorter words, too many abbreviations (src, api) are also words in another language.
  static let minLetters = 4
  static let maxEarlierWords = 3
  private static let insideWord: Set<Character> = ["'", "\u{2019}", "\u{02BC}", "-", "\"", "\u{05F3}", "\u{05F4}"] // Apostrophes, hyphen and Hebrew quote marks
  private static let neverBeforeWord: Set<Character> = [",", ".", ";", ":"]

  // What the keys look like on screen in this layout, or nil if that is uncertain.
  static func onScreen(_ word: TypedWord, _ layout: LanguageLayout) -> String? {
    word.unknown ? nil : renderAll(word, layout, allowDeadKeys: false)
  }

  // What the keys were meant to be in this layout. A dead key counts as its own character.
  static func intended(_ word: TypedWord, _ layout: LanguageLayout) -> String? {
    renderAll(word, layout, allowDeadKeys: true)
  }

  private static func renderAll(_ word: TypedWord, _ layout: LanguageLayout, allowDeadKeys: Bool) -> String? {
    var text = ""
    for key in word.keys {
      let (part, isDeadKey) = layout.render(key)
      if isDeadKey && !allowDeadKeys { return nil }
      if part.unicodeScalars.contains(where: { $0.properties.generalCategory == .control }) { return nil }
      text += part
    }
    return text
  }

  private static func isDigit(_ c: Character) -> Bool {
    c.unicodeScalars.contains { $0.properties.generalCategory == .decimalNumber }
  }

  // The word without punctuation around it, or "" if it cannot be one ordinary word.
  static func core(_ text: String) -> String {
    let chars = Array(text)
    var start = 0
    var end = chars.count
    while start < end && !chars[start].isLetter { start += 1 }
    while end > start && !chars[end - 1].isLetter { end -= 1 }
    for (i, c) in chars.enumerated() {
      if isDigit(c) { return "" }
      if i < start && neverBeforeWord.contains(c) { return "" }
      if i > start && i < end && !c.isLetter && !insideWord.contains(c) { return "" }
    }
    return String(chars[start..<end])
  }

  private static func countLetters(_ text: String) -> Int {
    text.filter(\.isLetter).count
  }

  // Spell checkers accept any word in capitals, so also look at it in lower case.
  private static func isAllCaps(_ core: String) -> Bool {
    core.count > 1 && core == core.uppercased() && core != core.lowercased()
  }

  private static func isWordIn(_ layout: LanguageLayout, _ text: String) -> Bool {
    let core = core(text)
    return !core.isEmpty && layout.hasDictionary && layout.isWord(isAllCaps(core) ? core.lowercased() : core)
  }

  // `words` are the latest words, oldest first; the last one was just finished. `startsTyping` says that nothing was
  // typed before the first. `others` has one layout for each other language. Returns nil to leave the text alone, and
  // says why in `reason`, without quoting the text.
  static func decide(_ words: [TypedWord], startsTyping: Bool, current: LanguageLayout, others: [LanguageLayout],
                     undoneWords: UndoneWords) -> (plan: LayoutFixPlan?, reason: String) {
    guard let last = words.last, current.hasDictionary else { return (nil, "no dictionary for this language") }
    guard let shown = onScreen(last, current), !shown.isEmpty, !shown.contains(where: isDigit) else { return (nil, "unknown text") }
    if last.forced || undoneWords.contains(shown) { return (nil, "undone or converted with the hotkey before") }
    if isWordIn(current, shown) { return (nil, "already a word") }

    var reason = "no match"
    var target: LanguageLayout?
    for other in others {
      guard let text = intended(last, other), text != shown, isWordIn(other, text) else { continue }
      if countLetters(core(text)) < minLetters {
        reason = "too short"
        continue
      }
      // A word in two languages: no way to tell which was meant.
      if target != nil { return (nil, "more than one match") }
      target = other
    }
    guard let target, let newText = intended(last, target) else { return (nil, reason) }

    let plan = LayoutFixPlan(from: current, to: target, oldText: shown, newText: newText, word: shown, wordCount: 1)
    addEarlierWords(plan, words, startsTyping: startsTyping, undoneWords: undoneWords)
    return (plan, "fixed")
  }

  // Words just before it that were too short or too ambiguous to fix were probably typed in the wrong layout too.
  private static func addEarlierWords(_ plan: LayoutFixPlan, _ words: [TypedWord], startsTyping: Bool, undoneWords: UndoneWords) {
    let oldest = max(0, words.count - 1 - maxEarlierWords)
    var i = words.count - 2
    while i >= oldest {
      guard let shown = onScreen(words[i], plan.from), !shown.isEmpty, let intended = intended(words[i], plan.to),
            !words[i].forced, !undoneWords.contains(shown) else { return }
      if !isWordIn(plan.to, intended) { return }
      // A real word in both languages is only suspicious if typing began with it.
      if isWordIn(plan.from, shown) && !(i == 0 && startsTyping) { return }
      plan.oldText = shown + " " + plan.oldText
      plan.newText = intended + " " + plan.newText
      plan.wordCount += 1
      i -= 1
    }
  }

  // Convert one word to `target` because the user asked, whatever the dictionaries say.
  static func convert(_ word: TypedWord, current: LanguageLayout, target: LanguageLayout) -> LayoutFixPlan? {
    guard let shown = onScreen(word, current), !shown.isEmpty, let intended = intended(word, target), !intended.isEmpty else { return nil }
    return LayoutFixPlan(from: current, to: target, oldText: shown, newText: intended, word: shown, wordCount: 1)
  }
}
