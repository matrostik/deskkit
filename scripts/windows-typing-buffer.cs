using System.Collections.Generic;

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
