using System.Collections.Generic;

public struct Modifiers { public bool Shift, Control, Alt, Win, Caps; }

// Follows the modifier keys through key events that are held back, which Windows itself does not know about yet.
public class ModifierTracker {
    private const int CapsLock = 0x14, LeftWin = 0x5B, RightWin = 0x5C, LeftShift = 0xA0, RightShift = 0xA1, LeftControl = 0xA2, RightControl = 0xA3, LeftAlt = 0xA4, RightAlt = 0xA5;
    public static readonly int[] Keys = { LeftWin, RightWin, LeftShift, RightShift, LeftControl, RightControl, LeftAlt, RightAlt, CapsLock };
    private readonly HashSet<int> down;
    private bool caps;

    public ModifierTracker(IEnumerable<int> keysDown, bool capsOn) {
        down = new HashSet<int>(keysDown);
        caps = capsOn;
    }

    public void Handle(int key, bool isDown) {
        if (System.Array.IndexOf(Keys, key) < 0) return;
        if (!isDown) down.Remove(key);
        else if (down.Add(key) && key == CapsLock) caps = !caps; // Not again for each repeat.
    }

    public Modifiers Now {
        get {
            return new Modifiers {
                Shift = down.Contains(LeftShift) || down.Contains(RightShift),
                Control = down.Contains(LeftControl) || down.Contains(RightControl),
                Alt = down.Contains(LeftAlt) || down.Contains(RightAlt),
                Win = down.Contains(LeftWin) || down.Contains(RightWin),
                Caps = caps
            };
        }
    }
}

// The last few words typed, as key presses. It must always match the text just before the caret, because a fix deletes
// that text. Like the decider, it knows nothing about Windows. C# 5 only: Windows PowerShell 5.1 compiles this file.
public class TypingBuffer {
    private const int MaxWordKeys = 64;
    private readonly List<TypedWord> earlier = new List<TypedWord>(); // Finished words, each followed by one space.
    private int unknownPresses; // Presses in `Current` that are not in its Keys.

    public TypedWord Current { get; private set; }
    public bool StartsTyping { get; private set; } // Nothing was typed before the first word here.

    public TypingBuffer() { StartOver(); }

    public TypedWord LastFinished { get { return earlier.Count == 0 ? null : earlier[earlier.Count - 1]; } }

    // Copies, oldest first, ending with the unfinished word.
    public List<TypedWord> CopyWords() {
        var words = new List<TypedWord>();
        foreach (TypedWord word in earlier) words.Add(word.Copy());
        words.Add(Current.Copy());
        return words;
    }

    // The caret may be somewhere else now.
    public void StartOver() {
        earlier.Clear();
        StartWord();
        StartsTyping = true;
    }

    private void StartWord() {
        Current = new TypedWord();
        unknownPresses = 0;
    }

    public void AddKey(TypedKey key) {
        if (Current.Keys.Count >= MaxWordKeys) AddUnknown();
        else Current.Keys.Add(key);
    }

    // A press that may have typed something, but nobody knows what.
    public void AddUnknown() {
        Current.Unknown = true;
        unknownPresses++;
    }

    public void Space() {
        if (Current.Unknown || Current.Keys.Count == 0) {
            // Unknown text or a second space: nothing before this point can be replaced safely.
            earlier.Clear();
            StartsTyping = false;
        } else {
            earlier.Add(Current);
            KeepLastWords(LayoutDecider.MaxEarlierWords);
        }
        StartWord();
    }

    public void Erase() {
        if (Current.Unknown) {
            // Which press was erased is unknown, but once there are none left, neither is any text.
            if (unknownPresses > 0) unknownPresses--;
            else if (Current.Keys.Count > 0) Current.Keys.RemoveAt(Current.Keys.Count - 1);
            if (unknownPresses == 0 && Current.Keys.Count == 0) StartWord();
        } else if (Current.Keys.Count > 0) {
            Current.Keys.RemoveAt(Current.Keys.Count - 1);
        } else if (earlier.Count > 0) {
            Current = LastFinished;
            earlier.RemoveAt(earlier.Count - 1);
        } else {
            // Erased older text, often to clear the box and start again. Later fixes replace only what is typed from here.
            StartsTyping = true;
        }
    }

    public void KeepLastWords(int count) {
        if (earlier.Count <= count) return;
        earlier.RemoveRange(0, earlier.Count - count);
        StartsTyping = false;
    }
}
