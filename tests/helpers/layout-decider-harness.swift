import Foundation

// The macOS twin of layout-decider-harness.cs: the same JSON cases in, the same results out.
// Fake layouts: key code N is the Nth character of the layout's map.
final class FakeLayout: LanguageLayout {
  let tag: String
  let map: [Character]
  let deadKeys: Set<Character>
  let words: Set<String>?

  init(tag: String, map: String, words: String, deadKeys: String) {
    self.tag = tag
    self.map = Array(map)
    self.deadKeys = Set(deadKeys)
    self.words = words == "-" ? nil : Set(words.components(separatedBy: " "))
  }

  var hasDictionary: Bool { words != nil }

  // Like a real spell checker, accept a capital first letter.
  func isWord(_ text: String) -> Bool {
    guard let words, let first = text.first else { return false }
    return words.contains(text) || words.contains(first.lowercased() + text.dropFirst())
  }

  func render(_ key: TypedKey) -> (text: String, isDeadKey: Bool) {
    let c = map[key.keyCode]
    return (key.shift != key.caps ? c.uppercased() : String(c), deadKeys.contains(c))
  }
}

@main
enum DeciderHarness {
  // `actions`: a letter is a key, _ Space, < Backspace, ? an unknown character, ! starting over.
  // Returns the words, with ? after an unknown one, and > in front if typing started there.
  static func runBuffer(_ actions: String) -> String {
    let buffer = TypingBuffer()
    for c in actions {
      switch c {
      case "_": buffer.space()
      case "<": buffer.erase()
      case "?": buffer.addUnknown()
      case "!": buffer.startOver()
      default: buffer.addKey(TypedKey(keyCode: Int(c.unicodeScalars.first!.value), shift: false, caps: false))
      }
    }
    let words = buffer.copyWords().map { word in
      String(word.keys.map { Character(UnicodeScalar($0.keyCode)!) }) + (word.unknown ? "?" : "")
    }
    return (buffer.startsTyping ? ">" : "") + words.joined(separator: "_")
  }

  // `typed` is the text as it appears in the first layout. Returns "tag|old|new", or "none: reason".
  static func run(_ input: [String: Any]) -> String {
    let tags = input["tags"] as! [String]
    let maps = input["maps"] as! [String]
    let dictionaries = input["dictionaries"] as! [String]
    let deadKeys = input["deadKeys"] as! String
    let mark = input["mark"] as! String
    let layouts = tags.indices.map { FakeLayout(tag: tags[$0], map: maps[$0], words: dictionaries[$0], deadKeys: $0 == 0 ? deadKeys : "") }
    let firstMap = Array(maps[0])
    let words: [TypedWord] = (input["typed"] as! String).components(separatedBy: " ").map { text in
      let word = TypedWord()
      for c in text {
        let lower = Character(c.lowercased())
        word.keys.append(TypedKey(keyCode: firstMap.firstIndex(of: lower)!, shift: c != lower, caps: false))
      }
      return word
    }
    if mark == "forced" { words.last!.forced = true }
    if mark == "unknown" { words.last!.unknown = true }
    let undone = UndoneWords()
    for word in (input["ignored"] as! String).components(separatedBy: " ") { undone.add(word) }

    var plan: LayoutFixPlan?
    var reason = "not convertible"
    if mark == "convert" {
      plan = LayoutDecider.convert(words.last!, current: layouts[0], target: layouts[1])
    } else {
      (plan, reason) = LayoutDecider.decide(words, startsTyping: input["startsTyping"] as! Bool, current: layouts[0],
                                            others: Array(layouts.dropFirst()), undoneWords: undone)
    }
    guard let plan else { return "none: " + reason }
    return (plan.to as! FakeLayout).tag + "|" + plan.oldText + "|" + plan.newText
  }

  static func main() throws {
    let cases = try JSONSerialization.jsonObject(with: FileHandle.standardInput.readDataToEndOfFile()) as! [[String: Any]]
    let results = cases.map { input in
      if let actions = input["actions"] as? String { return runBuffer(actions) }
      return run(input)
    }
    FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: results))
  }
}
