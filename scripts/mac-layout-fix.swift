import AppKit
import ApplicationServices
import Carbon

// Replaces text typed in the wrong keyboard layout and switches to the right one: the macOS counterpart of
// windows-layout-fix.ps1 and windows-layout-fix.cs, with the same lines in and out.
//
// Input lines:   CONFIG {"automatic":true,"pauseFullscreen":true,"hotkey":"ctrl-shift-space|option-shift-space",
//                        "excludedLanguages":["he"],"pausedApps":["Terminal"]}   or   QUIT
// Output lines:  {"type":"state","state":"active|paused|blocked","app":"Terminal","languages":[{"tag":"en","name":"English","hasDictionary":true}]}
//                or   {"type":"error","message":"..."}
// "blocked": macOS has not yet allowed DeskKit to control the computer (Accessibility). It starts as soon as it may.
//
// Four threads:
// - Main: the event tap and the input sources, which macOS wants on the main thread. Every key waits for the tap, so it
//   only records keys and reads the verdict. It never asks another program or loads a dictionary.
// - Checker: decides, after each key, what Space should do. It may be slow, because other programs answer it.
// - Fixer: replaces the text and switches the input source, while the tap holds back whatever is typed meanwhile.
// - Input: reads DeskKit's lines. When DeskKit quits or crashes they end, so does this process, and macOS removes the tap.
// Typed keys stay in this process's memory and are never written anywhere.

private enum KeyCode {
  static let space = 0x31
  static let delete = 0x33
  // Keys that type characters on every ordinary keyboard, by position.
  static func typesCharacter(_ code: Int) -> Bool {
    (0x00...0x23).contains(code) || (0x25...0x2F).contains(code) || code == 0x32
  }
  // Number pad keys that type characters, which depend on Num Lock and not on the layout.
  static let numberPad: Set<Int> = [0x41, 0x43, 0x45, 0x4B, 0x4E, 0x51, 0x52, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5B, 0x5C]
}

struct LayoutFixSettings {
  var automatic = true
  var pauseFullscreen = true
  var hotkey = "ctrl-shift-space"
  var excludedLanguages = Set<String>()
  var pausedApps = Set<String>()

  init() {}

  init?(json: String) {
    guard let data = json.data(using: .utf8),
          let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return nil }
    automatic = object["automatic"] as? Bool ?? true
    pauseFullscreen = object["pauseFullscreen"] as? Bool ?? true
    hotkey = object["hotkey"] as? String ?? "ctrl-shift-space"
    excludedLanguages = Set((object["excludedLanguages"] as? [String] ?? []).map { $0.lowercased() })
    pausedApps = Set((object["pausedApps"] as? [String] ?? []).map { $0.lowercased() })
  }
}

// Where typing goes. A different place means the recorded keys no longer describe the text before the caret.
struct Place: Equatable {
  var appPID: pid_t = 0
  var sourceID = ""
}

private struct HeldEvent {
  let event: CGEvent
  let type: CGEventType
  let keyCode: Int
  let flags: CGEventFlags
  var isKeyDown: Bool { type == .keyDown }
}

// Exactly one of byHotkey, isUndo and neither (automatic). `word` is what the hotkey converts.
private final class Job {
  var plan: LayoutFixPlan?
  var word: TypedWord?
  var byHotkey = false
  var isUndo = false
  var endsWithSpace = false
  var pressFlags: CGEventFlags = [] // Of the key the job took over, to give it back unchanged.
  var place = Place()
  var session = 0
}

private func onMain<T>(_ work: () -> T) -> T {
  Thread.isMainThread ? work() : DispatchQueue.main.sync(execute: work)
}

final class LayoutFix {
  static let shared = LayoutFix()

  private static let ownInput: Int64 = 0x444B4C46 // Marks the events this helper posts.
  private static let pollSeconds = 0.5
  private static let layoutRefreshSeconds = 2.0
  private static let permissionPollSeconds = 1.0
  private static let layoutSwitchTimeout = 0.2
  private static let layoutSwitchPollMicroseconds: useconds_t = 5000
  private static let checkTimeout = 0.1 // How long Space may wait for an unfinished check.

  // Only for tests/manual/mac-layout-fix-check.sh, which can only type with posted keys.
  private let acceptPostedKeys = ProcessInfo.processInfo.environment["DESKKIT_LAYOUT_ACCEPT_POSTED"] == "1"
  // Print why each word was or was not fixed, but never the word.
  private let trace = ProcessInfo.processInfo.environment["DESKKIT_LAYOUT_TRACE"] == "1"

  private let typed = DispatchSemaphore(value: 0)
  private let fixer = DispatchQueue(label: "layout-fix.fixer", qos: .userInteractive)
  private let output = DispatchQueue(label: "layout-fix.output")
  private let layouts = Layouts()
  private let undoneWords = UndoneWords()
  private var tap: CFMachPort?
  private var started = false // Main thread only

  // Everything below is guarded by `gate`, which no thread may hold while waiting for another program.
  private let gate = NSCondition()
  private var settings = LayoutFixSettings()
  private var settingsVersion = 0
  // The checker's latest look at the front app, which the tap must not ask WindowServer for itself.
  private var isPaused = false
  private var pauseDecidedFor: pid_t = -1 // The app `isPaused` is about, under the current settings.
  private var fullscreenPID: pid_t = 0
  private let typing = TypingBuffer()
  private var place = Place()
  private var version = 0          // Changes with every recorded key.
  private var session = 0          // Changes when recording starts over.
  private var checkedVersion = -1
  private var verdict: LayoutFixPlan? // What Space should do, if checkedVersion == version.
  private var verdictReason = ""
  private var trustedSession = -1  // The last session known not to be in a password field.
  private var trustedField: AXUIElement?
  private var focusChanges = 0
  private var lastFix: LayoutFixPlan? // Set until the next key press, so the hotkey can undo it.
  private var holding = false
  private var held: [HeldEvent] = []
  private var swallowedKeyUps = Set<Int>() // Keys whose press went to the helper, so their release does too.

  // ---- Start and settings ----

  func listenToDeskKit() {
    Thread.detachNewThread {
      while let line = readLine() {
        let text = line.trimmingCharacters(in: .whitespaces)
        if text == "QUIT" { break }
        guard text.hasPrefix("CONFIG "), let next = LayoutFixSettings(json: String(text.dropFirst("CONFIG ".count))) else { continue }
        self.configure(next)
      }
      exit(0)
    }
  }

  private func configure(_ next: LayoutFixSettings) {
    gate.lock()
    settings = next
    settingsVersion += 1
    pauseDecidedFor = -1
    version += 1 // Any verdict was made under the old settings.
    gate.unlock()
    DispatchQueue.main.async { self.start() }
    typed.signal()
  }

  private func start() {
    if started { return }
    started = true
    if AXIsProcessTrusted() {
      startTap()
      return
    }
    // Asks once, and adds DeskKit to the list in System Settings.
    _ = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue(): true] as CFDictionary)
    writeLine(["type": "state", "state": "blocked", "app": "", "languages": []])
    Timer.scheduledTimer(withTimeInterval: LayoutFix.permissionPollSeconds, repeats: true) { timer in
      guard AXIsProcessTrusted() else { return }
      timer.invalidate()
      self.startTap()
    }
  }

  private func startTap() {
    layouts.refresh()
    let mask = [CGEventType.keyDown, .keyUp, .flagsChanged, .leftMouseDown, .rightMouseDown, .otherMouseDown]
      .reduce(CGEventMask(0)) { $0 | (1 << $1.rawValue) }
    guard let created = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap, options: .defaultTap,
                                          eventsOfInterest: mask, callback: { _, type, event, _ in
      LayoutFix.shared.onEvent(type, event) ? nil : Unmanaged.passUnretained(event)
    }, userInfo: nil) else {
      fail("macOS refused the keyboard tap. Allow DeskKit in System Settings → Privacy & Security → Accessibility.")
    }
    tap = created
    CFRunLoopAddSource(CFRunLoopGetMain(), CFMachPortCreateRunLoopSource(kCFAllocatorDefault, created, 0), .commonModes)
    CGEvent.tapEnable(tap: created, enable: true)
    Thread.detachNewThread { self.check() }
  }

  // DeskKit starts a new helper. macOS removes the tap with the process, so no key can stay held back.
  private func fail(_ message: String) -> Never {
    output.sync { emit(["type": "error", "message": message]) }
    exit(1)
  }

  // ---- Main thread: the tap ----

  // Returns true to keep the event from the app.
  private func onEvent(_ type: CGEventType, _ event: CGEvent) -> Bool {
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
      if let tap { CGEvent.tapEnable(tap: tap, enable: true) }
      gate.lock()
      startOver() // Keys went by unseen.
      gate.unlock()
      return false
    }
    if event.getIntegerValueField(.eventSourceUserData) == LayoutFix.ownInput { return false }
    gate.lock()
    defer { gate.unlock() }
    if type == .leftMouseDown || type == .rightMouseDown || type == .otherMouseDown {
      startOver() // A click may move the caret.
      return false
    }
    return handleKey(type, event)
  }

  private func handleKey(_ type: CGEventType, _ event: CGEvent) -> Bool {
    let keyCode = Int(event.getIntegerValueField(.keyboardEventKeycode))
    let isRepeat = event.getIntegerValueField(.keyboardEventAutorepeat) != 0
    if type == .keyUp && swallowedKeyUps.remove(keyCode) != nil { return true }
    if type == .keyDown && isRepeat && swallowedKeyUps.contains(keyCode) { return true }
    let isPosted = event.getIntegerValueField(.eventSourceStateID) != Int64(CGEventSourceStateID.hidSystemState.rawValue)
    if isPosted && !acceptPostedKeys {
      // Another program typed this, so the text before the caret is unknown.
      if type == .keyDown {
        startOver()
        writeTrace("keys sent by another program")
      }
      return false
    }
    if holding {
      held.append(HeldEvent(event: event.copy() ?? event, type: type, keyCode: keyCode, flags: event.flags))
      return true
    }
    guard type == .keyDown else { return false }

    let flags = event.flags
    if isHotkey(keyCode, flags), canUseHotkey() {
      startHotkeyJob(flags)
      swallowedKeyUps.insert(keyCode)
      return true
    }
    let now = currentPlace()
    if now != place { startOver() }
    place = now
    if keyCode == KeyCode.space && flags.isDisjoint(with: [.maskCommand, .maskControl, .maskAlternate]) {
      if startAutomaticJob(flags) {
        swallowedKeyUps.insert(keyCode)
        return true
      }
      writeTrace(describeWord())
    }
    record(keyCode, flags)
    typed.signal()
    return false
  }

  // Main thread only.
  private func currentPlace() -> Place {
    Place(appPID: NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0, sourceID: currentInputSourceID())
  }

  // From the checker, which looks again after every key, because asking WindowServer here would hold up typing.
  private func isOffInFullscreen() -> Bool {
    settings.pauseFullscreen && fullscreenPID != 0 && fullscreenPID == place.appPID
  }

  // Until the checker has looked at this app under these settings, treat it as paused.
  private func isPausedHere() -> Bool {
    isPaused || pauseDecidedFor != place.appPID
  }

  // Keep `typing` and the rest in step with one key press that reaches the app.
  private func record(_ keyCode: Int, _ flags: CGEventFlags) {
    version += 1
    lastFix = nil
    if flags.contains(.maskCommand) || flags.contains(.maskControl) {
      startOver()
    } else if flags.contains(.maskAlternate) {
      // Option types other characters, and with Delete or an arrow it moves by words.
      if KeyCode.typesCharacter(keyCode) { typing.addUnknown() } else { startOver() }
    } else if keyCode == KeyCode.space {
      typing.space()
    } else if keyCode == KeyCode.delete {
      typing.erase()
    } else if KeyCode.numberPad.contains(keyCode) {
      typing.addUnknown()
    } else if KeyCode.typesCharacter(keyCode) {
      typing.addKey(TypedKey(keyCode: keyCode, shift: flags.contains(.maskShift), caps: flags.contains(.maskAlphaShift)))
    } else {
      startOver() // Return, Tab, arrows and so on
    }
  }

  private func startOver() {
    typing.startOver()
    lastFix = nil
    version += 1
    session += 1
    gate.broadcast() // A fix waiting for this text's check can stop.
  }

  // Why Space will or will not fix the word before it.
  private func describeWord() -> String {
    if isPausedHere() { return "paused" }
    if typing.current.unknown { return "unknown text" }
    if typing.current.keys.isEmpty { return "no word before the space" }
    if trustedSession != session { return "field not checked" }
    return checkedVersion == version ? verdictReason : "check not finished"
  }

  private func isChecked() -> Bool { checkedVersion == version && trustedSession == session }

  // Returns whether the job takes over the Space: to fix the word, or to wait for a check that is almost done.
  private func startAutomaticJob(_ flags: CGEventFlags) -> Bool {
    guard settings.automatic, !isPausedHere(), !typing.current.unknown, typing.current.keys.count >= LayoutDecider.minLetters else { return false }
    if isChecked() && verdict == nil { return false }
    if isOffInFullscreen() { return false }
    let job = Job()
    job.endsWithSpace = true
    job.pressFlags = flags
    job.place = place
    hold(job)
    return true
  }

  // ---- Hotkey (main thread) ----

  // Fires on the Space, while the modifiers are still down. Posted events carry their own flags, so they do not mix.
  private func isHotkey(_ keyCode: Int, _ flags: CGEventFlags) -> Bool {
    guard keyCode == KeyCode.space, flags.contains(.maskShift), !flags.contains(.maskCommand) else { return false }
    let option = flags.contains(.maskAlternate)
    let control = flags.contains(.maskControl)
    return settings.hotkey == "option-shift-space" ? option && !control : control && !option
  }

  // When there is nothing to undo or convert, the key belongs to the app.
  private func canUseHotkey() -> Bool {
    guard trustedSession == session, currentPlace() == place, !isOffInFullscreen() else { return false }
    return lastFix != nil || (wordToConvert() != nil && hasLayoutToConvertTo())
  }

  // Conversion goes from the current layout to the next language, so both must take part.
  private func hasLayoutToConvertTo() -> Bool {
    let inUse = layouts.inUse(current: place.sourceID, excluded: settings.excludedLanguages)
    return inUse.count >= 2 && inUse.contains { $0.id == place.sourceID }
  }

  private func wordToConvert() -> TypedWord? {
    if typing.current.unknown { return nil }
    return typing.current.keys.isEmpty ? typing.lastFinished : typing.current
  }

  private func startHotkeyJob(_ flags: CGEventFlags) {
    let job: Job
    if let done = lastFix {
      job = Job()
      job.plan = LayoutFixPlan(from: done.to, to: done.from, oldText: done.newText, newText: done.oldText, word: done.word, wordCount: done.wordCount)
      job.isUndo = true
      job.endsWithSpace = true
    } else {
      job = Job()
      job.byHotkey = true
      job.word = wordToConvert()?.copy()
      job.endsWithSpace = typing.current.keys.isEmpty
    }
    job.pressFlags = flags
    job.place = place
    hold(job)
  }

  // ---- Fixer ----

  private func hold(_ job: Job) {
    holding = true
    job.session = session
    fixer.async { self.run(job) }
  }

  private func run(_ job: Job) {
    defer { releaseHeldKeys() }
    guard let plan = makePlan(job) else {
      // Nothing to do after all, so the app gets its key: the Space, or the hotkey, which may mean something there.
      giveKeyBack(job)
      return
    }
    guard isTextInPlace(job) else {
      if !job.byHotkey && !job.isUndo { giveKeyBack(job) }
      return
    }
    job.plan = plan
    replaceText(job, plan)
    let switched = (plan.to as? InstalledLayout).map(switchInputSource) ?? false
    gate.lock()
    remember(job, plan, switched: switched)
    gate.unlock()
  }

  // Returns nil to leave the text alone.
  private func makePlan(_ job: Job) -> LayoutFixPlan? {
    if job.isUndo { return job.plan }
    if job.byHotkey { return makeConversion(job) }
    let deadline = Date(timeIntervalSinceNow: LayoutFix.checkTimeout)
    gate.lock()
    defer { gate.unlock() }
    while session == job.session && !isChecked() {
      if !gate.wait(until: deadline) { break } // Lets go of `gate` meanwhile.
    }
    if session != job.session { return nil }
    writeTrace(describeWord())
    return isChecked() ? verdict : nil
  }

  private func makeConversion(_ job: Job) -> LayoutFixPlan? {
    gate.lock()
    let excluded = settings.excludedLanguages
    gate.unlock()
    let inUse = layouts.inUse(current: job.place.sourceID, excluded: excluded)
    guard let word = job.word, inUse.count >= 2, let from = inUse.firstIndex(where: { $0.id == job.place.sourceID }) else { return nil }
    return LayoutDecider.convert(word, current: inUse[from], target: inUse[(from + 1) % inUse.count])
  }

  // The last look before deleting anything: no click, focus change, paused app or password field since the key was pressed.
  // Apps that do not name their focused field compare as nil to nil; secure input still covers their password fields.
  private func isTextInPlace(_ job: Job) -> Bool {
    let (now, front) = onMain { (currentPlace(), ForegroundApp.current()) }
    guard now == job.place else { return false }
    let field = FocusedField.element()
    if FocusedField.isPassword(field) { return false } // The field may have turned secure since it was checked.
    gate.lock()
    defer { gate.unlock() }
    let isAutomatic = !job.byHotkey && !job.isUndo
    if isAutomatic && front?.isIn(settings.pausedApps) != false { return false }
    return session == job.session && trustedSession == session && FocusedField.isSame(field, trustedField)
  }

  // Posts the key the job took over, but only where it was typed: in another app it could do something unrelated.
  private func giveKeyBack(_ job: Job) {
    let samePlace = onMain { currentPlace() } == job.place
    gate.lock()
    if !samePlace {
      startOver()
    } else if !job.byHotkey && !job.isUndo {
      typing.space()
      lastFix = nil
      version += 1
    }
    gate.unlock()
    if samePlace {
      post(press(KeyCode.space, flags: job.pressFlags))
    } else {
      writeTrace("the app changed, so the key was dropped")
    }
  }

  private func replaceText(_ job: Job, _ plan: LayoutFixPlan) {
    // An automatic fix runs instead of the Space, so that is not on screen yet.
    let spaceIsOnScreen = job.endsWithSpace && (job.byHotkey || job.isUndo)
    let erase = plan.oldText.count + (spaceIsOnScreen ? 1 : 0)
    var events: [CGEvent] = []
    for _ in 0..<erase { events += press(KeyCode.delete) }
    for character in plan.newText { events += press(text: String(character)) }
    if job.endsWithSpace { events += press(KeyCode.space) }
    post(events)
  }

  private func switchInputSource(to layout: InstalledLayout) -> Bool {
    guard onMain({ TISSelectInputSource(layout.source) }) == noErr else { return false }
    let deadline = Date(timeIntervalSinceNow: LayoutFix.layoutSwitchTimeout)
    while onMain({ currentInputSourceID() }) != layout.id {
      if Date() >= deadline { return false }
      usleep(LayoutFix.layoutSwitchPollMicroseconds)
    }
    return true
  }

  // After a fix the same keys describe the text again, now read through the new layout.
  private func remember(_ job: Job, _ plan: LayoutFixPlan, switched: Bool) {
    if job.isUndo { undoneWords.add(plan.word) }
    if session != job.session { return } // A click meanwhile: the caret may be elsewhere.
    if !switched {
      startOver() // The input source stayed, so the keys no longer match the text.
      trustedSession = session // Still the same field, so the fix can be undone.
    } else {
      place.sourceID = (plan.to as? InstalledLayout)?.id ?? place.sourceID
      if job.byHotkey {
        // Words before the converted ones are still in the old layout.
        (job.endsWithSpace ? typing.lastFinished : typing.current)?.forced = true
        typing.keepLastWords(job.endsWithSpace ? 1 : 0)
      } else if !job.isUndo {
        typing.space()
        typing.keepLastWords(plan.wordCount)
      }
    }
    version += 1
    lastFix = job.isUndo || job.byHotkey ? nil : plan
  }

  private func releaseHeldKeys() {
    while true {
      gate.lock()
      if held.isEmpty {
        holding = false
        gate.unlock()
        typed.signal()
        return
      }
      let events = held
      held.removeAll()
      for keyEvent in events where keyEvent.isKeyDown { record(keyEvent.keyCode, keyEvent.flags) }
      gate.unlock()
      post(events.map(replay))
    }
  }

  // Made again from the key code, so the key types what it means in the new input source.
  private func replay(_ keyEvent: HeldEvent) -> CGEvent {
    if keyEvent.type == .flagsChanged, let copy = keyEvent.event.copy() { return mark(copy) }
    let event = CGEvent(keyboardEventSource: eventSource(), virtualKey: CGKeyCode(keyEvent.keyCode), keyDown: keyEvent.isKeyDown) ?? keyEvent.event
    event.flags = keyEvent.flags
    event.setIntegerValueField(.keyboardEventAutorepeat, value: keyEvent.event.getIntegerValueField(.keyboardEventAutorepeat))
    return mark(event)
  }

  // Its own state, so that keys the user is holding, such as the hotkey's, do not change these events.
  private func eventSource() -> CGEventSource? { CGEventSource(stateID: .privateState) }

  private func mark(_ event: CGEvent) -> CGEvent {
    event.setIntegerValueField(.eventSourceUserData, value: LayoutFix.ownInput)
    return event
  }

  private func press(_ keyCode: Int, flags: CGEventFlags = []) -> [CGEvent] {
    let source = eventSource()
    return [true, false].compactMap { isDown in
      guard let event = CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(keyCode), keyDown: isDown) else { return nil }
      event.flags = flags
      return mark(event)
    }
  }

  private func press(text: String) -> [CGEvent] {
    let units = Array(text.utf16)
    return press(0).map { event in
      event.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
      return event
    }
  }

  private func post(_ events: [CGEvent]) {
    for event in events { event.post(tap: .cghidEventTap) }
  }

  // ---- Checker thread ----

  private func check() {
    var reported: String?
    var lastRefresh = Date.distantPast
    while true {
      if Date().timeIntervalSince(lastRefresh) >= LayoutFix.layoutRefreshSeconds {
        onMain { layouts.refresh() }
        layouts.verifyDictionaries()
        lastRefresh = Date()
      }
      let app = onMain { ForegroundApp.current() }
      gate.lock()
      let now = settings
      let nowVersion = settingsVersion
      gate.unlock()
      let isFullscreen = app.map { ForegroundApp.isFullscreen($0.pid) } == true
      let isGame = now.pauseFullscreen && isFullscreen
      let paused = isGame || app?.isIn(now.pausedApps) == true
      gate.lock()
      fullscreenPID = isFullscreen ? app?.pid ?? 0 : 0
      if settingsVersion == nowVersion {
        isPaused = paused
        pauseDecidedFor = app?.pid ?? 0
      }
      gate.unlock()
      // Leave full-screen apps entirely alone: no questions about their fields, and so no hotkey either.
      if !isGame {
        watchFocus()
        checkTyping(now, paused: paused)
      }

      let state: [String: Any] = ["type": "state", "state": paused ? "paused" : "active", "app": paused ? app?.shownName ?? "" : "",
                                  "languages": layouts.describe()]
      let line = LayoutFix.json(state)
      if line != reported { writeLine(state) }
      reported = line
      _ = typed.wait(timeout: .now() + LayoutFix.pollSeconds)
    }
  }

  // The focus may have moved to another field in the same window without a click, such as a password field.
  // The keys typed so far are in the old field, so start over rather than let Delete reach the new one.
  private func watchFocus() {
    gate.lock()
    let isTrusted = trustedSession == session
    let expected = trustedField
    gate.unlock()
    guard isTrusted, !FocusedField.isSame(FocusedField.element(), expected) else { return }
    gate.lock()
    focusChanges += 1
    startOver()
    trustedField = nil
    gate.unlock()
    writeTrace("the focus moved to another field")
  }

  private func checkTyping(_ now: LayoutFixSettings, paused: Bool) {
    gate.lock()
    // The hotkey needs to know the field too, even between words.
    if (typing.current.keys.isEmpty && typing.lastFinished == nil && lastFix == nil) || isChecked() {
      gate.unlock()
      return
    }
    let checking = version
    let checkingSession = session
    let checkingFocus = focusChanges
    let trusted = trustedSession == session
    let startsHere = typing.startsTyping
    let where_ = place
    let words = typing.copyWords()
    gate.unlock()

    if !trusted {
      let field = FocusedField.element()
      let isPassword = FocusedField.isPassword(field)
      gate.lock()
      defer { gate.unlock() }
      if session != checkingSession || focusChanges != checkingFocus { return } // Another check is on its way.
      if isPassword {
        startOver()
        return
      }
      trustedSession = session
      trustedField = field
    }

    var next: LayoutFixPlan?
    var reason = "automatic fixing is off, or this language is"
    if now.automatic && !paused && !(words.last?.keys.isEmpty ?? true) {
      let inUse = layouts.inUse(current: where_.sourceID, excluded: now.excludedLanguages)
      if let from = inUse.first(where: { $0.id == where_.sourceID }) {
        (next, reason) = LayoutDecider.decide(words, startsTyping: startsHere, current: from, others: inUse.filter { $0 !== from },
                                              undoneWords: undoneWords)
      }
    }
    gate.lock()
    defer { gate.unlock() }
    if version != checking || focusChanges != checkingFocus { return }
    verdict = next
    verdictReason = reason
    checkedVersion = checking
    gate.broadcast()
  }

  // ---- Output ----

  private static func json(_ object: [String: Any]) -> String {
    guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]) else { return "{}" }
    return String(decoding: data, as: UTF8.self)
  }

  private func emit(_ object: [String: Any]) {
    print(LayoutFix.json(object))
    fflush(stdout)
  }

  // Written by another thread, so the tap never waits for DeskKit to read.
  private func writeLine(_ object: [String: Any]) {
    output.async { self.emit(object) }
  }

  private func writeTrace(_ reason: String) {
    guard trace else { return }
    let time = DateFormatter.localizedString(from: Date(), dateStyle: .none, timeStyle: .medium)
    output.async {
      print("\(time) \(reason)")
      fflush(stdout)
    }
  }
}

@main
enum LayoutFixMain {
  static func main() {
    LayoutFix.shared.listenToDeskKit()
    // A run loop for the tap, and for NSWorkspace to keep the front app current. No Dock icon.
    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)
    app.run()
  }
}
