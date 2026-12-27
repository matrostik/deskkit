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

    // `typed` is the text as it appears in the first layout. Returns "tag|old|new", or "none".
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
        LayoutFixPlan plan = mark == "convert"
            ? LayoutDecider.Convert(words.Last(), layouts[0], layouts[1])
            : LayoutDecider.Decide(words, startsTyping, layouts[0], layouts.Skip(1).ToArray(), ignored.Split(' '));
        return plan == null ? "none" : ((FakeLayout)plan.To).Tag + "|" + plan.OldText + "|" + plan.NewText;
    }
}
