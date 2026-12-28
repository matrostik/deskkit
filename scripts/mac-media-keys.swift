import AppKit
import Foundation

// Listens for the keyboard volume keys and prints one JSON object per key press.
// The LG HDMI output has no macOS volume, so these keys never change a system level.
// Needs Input Monitoring for the app that starts it (DeskKit), not Accessibility.
final class KeyTap {
  private var port: CFMachPort?
  private let volumeUp = 0
  private let volumeDown = 1
  private let auxControlSubtype = 8
  private let keyDownState = 0x0A

  func start() -> Bool {
    let mask = CGEventMask(1 << 14)
    let userInfo = Unmanaged.passUnretained(self).toOpaque()
    guard let created = CGEvent.tapCreate(
      tap: .cgSessionEventTap,
      place: .headInsertEventTap,
      options: .listenOnly,
      eventsOfInterest: mask,
      callback: { _, type, event, userInfo in
        let tap = Unmanaged<KeyTap>.fromOpaque(userInfo!).takeUnretainedValue()
        return tap.handle(type: type, event: event)
      },
      userInfo: userInfo
    ) else {
      return false
    }
    port = created
    let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, created, 0)
    CFRunLoopAddSource(CFRunLoopGetCurrent(), source, .commonModes)
    CGEvent.tapEnable(tap: created, enable: true)
    return true
  }

  func handle(type: CGEventType, event: CGEvent) -> Unmanaged<CGEvent>? {
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
      if let port { CGEvent.tapEnable(tap: port, enable: true) }
      return Unmanaged.passUnretained(event)
    }
    guard let nsEvent = NSEvent(cgEvent: event), nsEvent.subtype.rawValue == auxControlSubtype else {
      return Unmanaged.passUnretained(event)
    }
    let data1 = nsEvent.data1
    let keyCode = (data1 & 0xFFFF0000) >> 16
    let keyDown = ((data1 & 0xFF00) >> 8) == keyDownState
    guard keyDown else { return Unmanaged.passUnretained(event) }
    let direction: Int
    switch keyCode {
    case volumeUp: direction = 1
    case volumeDown: direction = -1
    default: return Unmanaged.passUnretained(event)
    }
    print("{\"type\":\"key\",\"direction\":\(direction)}")
    fflush(stdout)
    return Unmanaged.passUnretained(event)
  }
}

func report(_ line: String) {
  print(line)
  fflush(stdout)
}

// Without Input Monitoring, macOS still creates a listen-only tap but never delivers key events to it.
// Ask once (this adds the app to the Input Monitoring list), then wait until the user allows it.
let permissionPollSeconds: UInt32 = 2
if !CGPreflightListenEventAccess() {
  _ = CGRequestListenEventAccess()
  report("{\"type\":\"error\",\"error\":\"input-monitoring\"}")
  while !CGPreflightListenEventAccess() { sleep(permissionPollSeconds) }
}

// Permission is granted by now, so a failure here is something else and must not ask for it again.
let tap = KeyTap()
if !tap.start() {
  report("{\"type\":\"error\",\"error\":\"tap-failed\"}")
  exit(1)
}
report("{\"type\":\"ready\"}")
CFRunLoopRun()
