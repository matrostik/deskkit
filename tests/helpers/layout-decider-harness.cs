using System;
using System.Collections.Generic;
using System.Linq;

// Fake layouts for tests/layout-decider.test.js. Scan code N is the Nth character of the layout's map.
public class FakeLayout : LanguageLayout {
    public string Tag, Map, DeadKeys;
    public HashSet<string> Words;
    public override bool HasDictionary { get { return Words != null; } }
    // Like a real spell checker, accept a capital first letter.
    public override bool IsWord(string text) { return Words.Contains(text) || Words.Contains(char.ToLowerInvariant(text[0]) + text.Substring(1)); }
    public override string Render(TypedKey key, out bool isDeadKey) {
        char c = Map[key.ScanCode];
        isDeadKey = DeadKeys.IndexOf(c) >= 0;
        return (key.Shift != key.Caps ? char.ToUpperInvariant(c) : c).ToString();
    }
}

public static class DeciderHarness {
    private static FakeLayout Parse(string tag, string map, string words, string deadKeys) {
        return new FakeLayout { Tag = tag, Map = map, DeadKeys = deadKeys, Words = words == "-" ? null : new HashSet<string>(words.Split(' ')) };
    }

    // `events` are +key and -key, in hexadecimal. Returns the modifiers in effect afterwards.
    public static string RunModifiers(int[] keysDown, string[] events) {
        var tracker = new ModifierTracker(keysDown, false);
        foreach (string text in events) tracker.Handle(Convert.ToInt32(text.Substring(1), 16), text[0] == '+');
        Modifiers now = tracker.Now;
        return string.Join(" ", new[] { now.Shift ? "shift" : "", now.Control ? "ctrl" : "", now.Alt ? "alt" : "", now.Win ? "win" : "", now.Caps ? "caps" : "" }.Where(name => name != ""));
    }

    // `actions`: a letter is a key, _ Space, < Backspace, ? an unknown character, ! starting over.
    // Returns the words, with ? after an unknown one, and > in front if typing started there.
    public static string RunBuffer(string actions) {
        var buffer = new TypingBuffer();
        foreach (char c in actions) {
            if (c == '_') buffer.Space();
            else if (c == '<') buffer.Erase();
            else if (c == '?') buffer.AddUnknown();
            else if (c == '!') buffer.StartOver();
            else buffer.AddKey(new TypedKey(c, false, false));
        }
        var words = buffer.CopyWords().Select(word => string.Concat(word.Keys.Select(key => (char)key.ScanCode)) + (word.Unknown ? "?" : ""));
        return (buffer.StartsTyping ? ">" : "") + string.Join("_", words);
    }

    // `typed` is the text as it appears in the first layout. Returns "tag|old|new", or "none: reason".
    public static string Run(string[] tags, string[] maps, string[] dictionaries, string deadKeys, string typed, bool startsTyping, string ignored, string mark) {
        var layouts = tags.Select((tag, i) => Parse(tag, maps[i], dictionaries[i], i == 0 ? deadKeys : "")).ToArray();
        var words = new List<TypedWord>();
        foreach (string text in typed.Split(' ')) {
            var word = new TypedWord();
            foreach (char c in text) {
                char lower = char.ToLowerInvariant(c);
                word.Keys.Add(new TypedKey(maps[0].IndexOf(lower), c != lower, false));
            }
            words.Add(word);
        }
        if (mark == "forced") words.Last().Forced = true;
        if (mark == "unknown") words.Last().Unknown = true;
        var undone = new UndoneWords();
        foreach (string word in ignored.Split(' ')) undone.Add(word);
        string reason = "not convertible";
        LayoutFixPlan plan = mark == "convert"
            ? LayoutDecider.Convert(words.Last(), layouts[0], layouts[1])
            : LayoutDecider.Decide(words, startsTyping, layouts[0], layouts.Skip(1).ToArray(), undone, out reason);
        return plan == null ? "none: " + reason : ((FakeLayout)plan.To).Tag + "|" + plan.OldText + "|" + plan.NewText;
    }
}
