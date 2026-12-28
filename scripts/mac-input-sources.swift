import AppKit
import ApplicationServices
import Carbon

// What the layout fix asks macOS: the keyboard layouts and their dictionaries, the app in front and the focused field.

func tisProperty<T>(_ source: TISInputSource, _ key: CFString) -> T? {
  guard let pointer = TISGetInputSourceProperty(source, key) else { return nil }
  return Unmanaged<AnyObject>.fromOpaque(pointer).takeUnretainedValue() as? T
}

// The input source typing goes to now. Main thread only, like every Text Input Sources call.
func currentInputSourceID() -> String {
  guard let source = TISCopyCurrentKeyboardInputSource()?.takeRetainedValue() else { return "" }
  return tisProperty(source, kTISPropertyInputSourceID) ?? ""
}

// One enabled keyboard layout, with the macOS spell checker for its language.
final class InstalledLayout: LanguageLayout {
  // Written with input methods, where keys do not map to characters one by one.
  private static let inputMethodLanguages: Set<String> = ["ja", "ko", "zh"]
  // The keys z x c v b n m: letters in ordinary layouts, and no word in any language.
  private static let nonsenseKeys = [0x06, 0x07, 0x08, 0x09, 0x0B, 0x2D, 0x2E]

  let id: String
  let tag: String  // Of the language, such as "en"
  let name: String // Such as "English"
  let source: TISInputSource
  private let layoutData: Data
  private let spellLanguage: String?
  // Set once the spell checker has proved it is ready. Only the checker thread uses it.
  private(set) var hasDictionary = false

  // Main thread only.
  init?(source: TISInputSource) {
    guard let id: String = tisProperty(source, kTISPropertyInputSourceID),
          let data: Data = tisProperty(source, kTISPropertyUnicodeKeyLayoutData),
          let language = (tisProperty(source, kTISPropertyInputSourceLanguages) as [String]?)?.first else { return nil }
    let tag = String(language.split(separator: "-").first ?? Substring(language)).lowercased()
    if InstalledLayout.inputMethodLanguages.contains(tag) { return nil }
    self.id = id
    self.tag = tag
    self.name = Locale(identifier: "en").localizedString(forLanguageCode: tag) ?? tag
    self.source = source
    self.layoutData = data
    let available = NSSpellChecker.shared.availableLanguages
    spellLanguage = available.first { $0.lowercased() == tag } ?? available.first { $0.lowercased().hasPrefix(tag + "_") }
  }

  // The spell checker loads a dictionary in the background and meanwhile accepts anything, so trust it only once it
  // turns down nonsense.
  func verifyDictionary() {
    guard !hasDictionary, spellLanguage != nil else { return }
    let nonsense = InstalledLayout.nonsenseKeys.map { render(TypedKey(keyCode: $0, shift: false, caps: false)).text }.joined()
    hasDictionary = !nonsense.isEmpty && !spellCheckerAccepts(nonsense)
  }

  func isWord(_ text: String) -> Bool { spellCheckerAccepts(text) }

  private func spellCheckerAccepts(_ text: String) -> Bool {
    guard let spellLanguage else { return false }
    let misspelled = NSSpellChecker.shared.checkSpelling(of: text, startingAt: 0, language: spellLanguage, wrap: false,
                                                          inSpellDocumentWithTag: 0, wordCount: nil)
    return misspelled.location == NSNotFound
  }

  func render(_ key: TypedKey) -> (text: String, isDeadKey: Bool) {
    let modifiers = UInt32((key.shift ? shiftKey : 0) | (key.caps ? alphaLock : 0)) >> 8
    var deadKeyState: UInt32 = 0
    let text = translate(key.keyCode, modifiers, &deadKeyState, OptionBits(0))
    guard text.isEmpty && deadKeyState != 0 else { return (text, false) }
    var unused: UInt32 = 0
    return (translate(key.keyCode, modifiers, &unused, OptionBits(kUCKeyTranslateNoDeadKeysMask)), true)
  }

  private func translate(_ keyCode: Int, _ modifiers: UInt32, _ deadKeyState: inout UInt32, _ options: OptionBits) -> String {
    layoutData.withUnsafeBytes { raw -> String in
      guard let layout = raw.bindMemory(to: UCKeyboardLayout.self).baseAddress else { return "" }
      var chars = [UniChar](repeating: 0, count: 8)
      var length = 0
      let status = UCKeyTranslate(layout, UInt16(keyCode), UInt16(kUCKeyActionDown), modifiers, UInt32(LMGetKbdType()),
                                  options, &deadKeyState, chars.count, &length, &chars)
      return status == noErr ? String(utf16CodeUnits: chars, count: length) : ""
    }
  }
}

final class Layouts {
  private let lock = NSLock()
  private var known: [String: InstalledLayout] = [:]
  private var installed: [InstalledLayout] = []
  private var lastUsed: [String: String] = [:] // Language tag to the ID of the layout last used for it

  // Main thread only.
  func refresh() {
    let filter = [kTISPropertyInputSourceCategory: kTISCategoryKeyboardInputSource!,
                  kTISPropertyInputSourceType: kTISTypeKeyboardLayout!,
                  kTISPropertyInputSourceIsSelectCapable: true] as CFDictionary
    let sources = (TISCreateInputSourceList(filter, false)?.takeRetainedValue() as? [TISInputSource]) ?? []
    lock.lock()
    defer { lock.unlock() }
    installed = sources.compactMap { source in
      guard let id: String = tisProperty(source, kTISPropertyInputSourceID) else { return nil }
      if let layout = known[id] { return layout }
      let layout = InstalledLayout(source: source)
      known[id] = layout
      return layout
    }
  }

  func all() -> [InstalledLayout] {
    lock.lock()
    defer { lock.unlock() }
    return installed
  }

  func verifyDictionaries() { all().forEach { $0.verifyDictionary() } }

  private static func byLanguage(_ layouts: [InstalledLayout]) -> [(tag: String, layouts: [InstalledLayout])] {
    var groups: [(tag: String, layouts: [InstalledLayout])] = []
    for layout in layouts {
      if let index = groups.firstIndex(where: { $0.tag == layout.tag }) { groups[index].layouts.append(layout) } else { groups.append((layout.tag, [layout])) }
    }
    return groups
  }

  // One layout per language: `current` for its own language, and the last one used for the others.
  func inUse(current: String, excluded: Set<String>) -> [InstalledLayout] {
    lock.lock()
    defer { lock.unlock() }
    if let active = installed.first(where: { $0.id == current }) { lastUsed[active.tag] = current }
    return Layouts.byLanguage(installed.filter { !excluded.contains($0.tag) }).map { group in
      group.layouts.first { lastUsed[group.tag] == $0.id } ?? group.layouts[0]
    }
  }

  func describe() -> [[String: Any]] {
    Layouts.byLanguage(all()).map { group in
      let layout = group.layouts[0]
      return ["tag": layout.tag, "name": layout.name, "hasDictionary": layout.hasDictionary]
    }
  }
}

// The app in front.
struct ForegroundApp {
  let pid: pid_t
  let shownName: String
  private let names: [String]

  // Main thread only: NSWorkspace keeps this current through the main run loop.
  static func current() -> ForegroundApp? {
    guard let app = NSWorkspace.shared.frontmostApplication else { return nil }
    let bundleName = app.bundleURL?.deletingPathExtension().lastPathComponent
    let names = [app.localizedName, bundleName].compactMap { $0 }
    return ForegroundApp(pid: app.processIdentifier, shownName: names.first ?? "", names: names)
  }

  // By the name it shows, such as "Code", or the name of the app in Finder, such as "Visual Studio Code".
  func isIn(_ apps: Set<String>) -> Bool {
    names.contains { apps.contains($0.lowercased()) }
  }

  // Whether the app's front window covers a whole display, as a full-screen app or game does.
  static func isFullscreen(_ pid: pid_t) -> Bool {
    guard let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]],
          let front = windows.first(where: { ($0[kCGWindowOwnerPID as String] as? pid_t) == pid && ($0[kCGWindowLayer as String] as? Int) == 0 }),
          let boundsInfo = front[kCGWindowBounds as String] as? NSDictionary,
          let bounds = CGRect(dictionaryRepresentation: boundsInfo) else { return false }
    var count: UInt32 = 0
    guard CGGetActiveDisplayList(0, nil, &count) == .success, count > 0 else { return false }
    var displays = [CGDirectDisplayID](repeating: 0, count: Int(count))
    guard CGGetActiveDisplayList(count, &displays, &count) == .success else { return false }
    return displays.prefix(Int(count)).contains { bounds.contains(CGDisplayBounds($0)) }
  }
}

// The field typing goes to.
enum FocusedField {
  private static let maxWaitSeconds: Float = 0.25 // A busy app must not stall the checker.
  private static let systemWide: AXUIElement = {
    let element = AXUIElementCreateSystemWide()
    AXUIElementSetMessagingTimeout(element, maxWaitSeconds)
    return element
  }()

  // nil when the app does not say, as many apps built on web pages do not.
  static func element() -> AXUIElement? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(systemWide, kAXFocusedUIElementAttribute as CFString, &value) == .success,
          let value, CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    return (value as! AXUIElement)
  }

  // macOS turns on secure input for password fields, also in browsers, and then sends their keys to no one else.
  static func isPassword(_ element: AXUIElement?) -> Bool {
    if IsSecureEventInputEnabled() { return true }
    guard let element else { return false }
    var subrole: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, kAXSubroleAttribute as CFString, &subrole) == .success else { return false }
    return (subrole as? String) == (kAXSecureTextFieldSubrole as String)
  }

  static func isSame(_ a: AXUIElement?, _ b: AXUIElement?) -> Bool {
    switch (a, b) {
    case (nil, nil): return true
    case let (a?, b?): return CFEqual(a, b)
    default: return false
    }
  }
}
