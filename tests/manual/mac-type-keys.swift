// Types posted key presses for tests/manual/mac-layout-fix-check.sh.
// Steps, run in order:
//   trusted            exit 1 unless this process may post keys (Accessibility)
//   front:<bundle ID>  exit 3 unless that app is in front, so keys never go to another app
//   source             print the current keyboard layout ID
//   select:<id>        switch to that keyboard layout
//   type:<letters>     press the keys that type these letters and spaces on a US keyboard
//   hotkey:<name>      press ctrl-shift-space or option-shift-space
//   wait:<ms>          wait
import AppKit
import ApplicationServices
import Carbon
import Foundation

let keyCodes: [Character: CGKeyCode] = [
  "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11,
  "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "o": 31, "u": 32, "i": 34, "p": 35,
  "l": 37, "j": 38, "k": 40, "n": 45, "m": 46, " ": 49
]
let spaceKey: CGKeyCode = 49
let keyGapMicroseconds: useconds_t = 60_000
let source = CGEventSource(stateID: .hidSystemState)

func press(_ key: CGKeyCode, flags: CGEventFlags = []) {
  for isDown in [true, false] {
    let event = CGEvent(keyboardEventSource: source, virtualKey: key, keyDown: isDown)
    event?.flags = flags
    event?.post(tap: .cghidEventTap)
  }
  usleep(keyGapMicroseconds)
}

func currentSourceID() -> String {
  let current = TISCopyCurrentKeyboardInputSource().takeRetainedValue()
  guard let pointer = TISGetInputSourceProperty(current, kTISPropertyInputSourceID) else { return "" }
  return Unmanaged<CFString>.fromOpaque(pointer).takeUnretainedValue() as String
}

func select(_ id: String) {
  let filter = [kTISPropertyInputSourceID as String: id] as CFDictionary
  guard let list = TISCreateInputSourceList(filter, false)?.takeRetainedValue() as? [TISInputSource],
        let wanted = list.first else {
    FileHandle.standardError.write("No keyboard layout \(id)\n".data(using: .utf8)!)
    exit(2)
  }
  TISSelectInputSource(wanted)
  usleep(200_000)
}

for step in CommandLine.arguments.dropFirst() {
  let parts = step.split(separator: ":", maxSplits: 1).map(String.init)
  let value = parts.count > 1 ? parts[1] : ""
  switch parts[0] {
  case "trusted": exit(AXIsProcessTrusted() ? 0 : 1)
  case "front":
    let front = NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? "nothing"
    guard front == value else {
      FileHandle.standardError.write("\(front) is in front, not \(value)\n".data(using: .utf8)!)
      exit(3)
    }
  case "source": print(currentSourceID())
  case "select": select(value)
  case "type":
    for letter in value {
      guard let key = keyCodes[letter] else { fatalError("No key for \(letter)") }
      press(key)
    }
  case "hotkey":
    press(spaceKey, flags: value == "option-shift-space" ? [.maskAlternate, .maskShift] : [.maskControl, .maskShift])
  case "wait": usleep(useconds_t((Int(value) ?? 0) * 1000))
  default: fatalError("Unknown step \(step)")
  }
}
