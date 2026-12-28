// The last few words typed, as key presses. It must always match the text just before the caret, because a fix deletes
// that text. Like the decider, it knows nothing about macOS. The macOS twin of TypingBuffer in windows-typing-buffer.cs:
// change both together. macOS events carry their own modifier flags, so there is no ModifierTracker here.
final class TypingBuffer {
  private static let maxWordKeys = 64
  private var earlier: [TypedWord] = [] // Finished words, each followed by one space.
  private var unknownPresses = 0        // Presses in `current` that are not in its keys.

  private(set) var current = TypedWord()
  private(set) var startsTyping = true // Nothing was typed before the first word here.

  init() { startOver() }

  var lastFinished: TypedWord? { earlier.last }

  // Copies, oldest first, ending with the unfinished word.
  func copyWords() -> [TypedWord] {
    earlier.map { $0.copy() } + [current.copy()]
  }

  // The caret may be somewhere else now.
  func startOver() {
    earlier.removeAll()
    startWord()
    startsTyping = true
  }

  private func startWord() {
    current = TypedWord()
    unknownPresses = 0
  }

  func addKey(_ key: TypedKey) {
    if current.keys.count >= TypingBuffer.maxWordKeys { addUnknown() } else { current.keys.append(key) }
  }

  // A press that may have typed something, but nobody knows what.
  func addUnknown() {
    current.unknown = true
    unknownPresses += 1
  }

  func space() {
    if current.unknown || current.keys.isEmpty {
      // Unknown text or a second space: nothing before this point can be replaced safely.
      earlier.removeAll()
      startsTyping = false
    } else {
      earlier.append(current)
      keepLastWords(LayoutDecider.maxEarlierWords)
    }
    startWord()
  }

  func erase() {
    if current.unknown {
      // Which press was erased is unknown, but once there are none left, neither is any text.
      if unknownPresses > 0 {
        unknownPresses -= 1
      } else if !current.keys.isEmpty {
        current.keys.removeLast()
      }
      if unknownPresses == 0 && current.keys.isEmpty { startWord() }
    } else if !current.keys.isEmpty {
      current.keys.removeLast()
    } else if let last = earlier.popLast() {
      current = last
    } else {
      // Erased older text, often to clear the box and start again. Later fixes replace only what is typed from here.
      startsTyping = true
    }
  }

  func keepLastWords(_ count: Int) {
    guard earlier.count > count else { return }
    earlier.removeFirst(earlier.count - count)
    startsTyping = false
  }
}
