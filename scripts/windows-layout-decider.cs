using System;
using System.Collections.Generic;
using System.Security.Cryptography;
using System.Text;

// Decides whether text was typed in the wrong keyboard layout. It knows nothing about Windows, so it can be tested
// with made-up layouts and dictionaries. C# 5 only: Windows PowerShell 5.1 compiles this file.

// One key press, independent of the keyboard layout.
public struct TypedKey {
    public int ScanCode;
    public bool Shift, Caps;
    public TypedKey(int scanCode, bool shift, bool caps) { ScanCode = scanCode; Shift = shift; Caps = caps; }
}

public class TypedWord {
    public readonly List<TypedKey> Keys = new List<TypedKey>();
    public bool Unknown; // The screen may show something other than these keys, so leave the word alone.
    public bool Forced;  // Converted with the hotkey: do not automatically change it again.
    public TypedWord Copy() {
        var copy = new TypedWord();
        copy.Keys.AddRange(Keys);
        copy.Unknown = Unknown;
        copy.Forced = Forced;
        return copy;
    }
}

public abstract class LanguageLayout {
    // The characters a key types, or "" for none. A dead key waits for the next key before it types anything.
    public abstract string Render(TypedKey key, out bool isDeadKey);
    public abstract bool HasDictionary { get; }
    public abstract bool IsWord(string text);
}

// Replace the last `OldText.Length` characters with `NewText`. Neither includes the final space.
public class LayoutFixPlan {
    public LanguageLayout From, To;
    public string OldText, NewText;
    public string Word;   // The word that triggered the fix, as it appeared.
    public int WordCount; // How many of the last words are replaced.
}

// Words whose fix was undone. Keeps only fingerprints, so that no typed text stays in memory for long.
public class UndoneWords {
    private readonly HMACSHA256 hash = new HMACSHA256(); // Makes its own random key.
    private readonly HashSet<string> fingerprints = new HashSet<string>();
    private string Fingerprint(string word) { return Convert.ToBase64String(hash.ComputeHash(Encoding.Unicode.GetBytes(word))); }
    public void Add(string word) { lock (fingerprints) fingerprints.Add(Fingerprint(word)); }
    public bool Contains(string word) { lock (fingerprints) return fingerprints.Count > 0 && fingerprints.Contains(Fingerprint(word)); }
}

public static class LayoutDecider {
    // In shorter words, too many abbreviations (src, api) are also words in another language.
    public const int MinLetters = 4;
    public const int MaxEarlierWords = 3;
    private const string InsideWord = "'\u2019\u02BC-\"\u05F3\u05F4"; // Apostrophes, hyphen and Hebrew quote marks
    private const string NeverBeforeWord = ",.;:";

    // What the keys look like on screen in this layout, or null if that is uncertain.
    public static string OnScreen(TypedWord word, LanguageLayout layout) {
        return word.Unknown ? null : RenderAll(word, layout, false);
    }

    // What the keys were meant to be in this layout. A dead key counts as its own character.
    public static string Intended(TypedWord word, LanguageLayout layout) {
        return RenderAll(word, layout, true);
    }

    private static string RenderAll(TypedWord word, LanguageLayout layout, bool allowDeadKeys) {
        var text = new StringBuilder();
        foreach (TypedKey key in word.Keys) {
            bool isDeadKey;
            string part = layout.Render(key, out isDeadKey);
            if (isDeadKey && !allowDeadKeys) return null;
            foreach (char c in part) if (char.IsControl(c)) return null;
            text.Append(part);
        }
        return text.ToString();
    }

    // The word without punctuation around it, or "" if it cannot be one ordinary word.
    public static string Core(string text) {
        int start = 0, end = text.Length;
        while (start < end && !char.IsLetter(text[start])) start++;
        while (end > start && !char.IsLetter(text[end - 1])) end--;
        for (int i = 0; i < text.Length; i++) {
            char c = text[i];
            if (char.IsDigit(c)) return "";
            if (i < start && NeverBeforeWord.IndexOf(c) >= 0) return "";
            if (i > start && i < end && !char.IsLetter(c) && InsideWord.IndexOf(c) < 0) return "";
        }
        return text.Substring(start, end - start);
    }

    private static int CountLetters(string text) {
        int count = 0;
        foreach (char c in text) if (char.IsLetter(c)) count++;
        return count;
    }

    // Spell checkers accept any word in capitals, so also look at it in lower case.
    private static bool IsAllCaps(string core) {
        return core.Length > 1 && core == core.ToUpperInvariant() && core != core.ToLowerInvariant();
    }

    private static bool IsWordIn(LanguageLayout layout, string text) {
        string core = Core(text);
        return core.Length > 0 && layout.HasDictionary && layout.IsWord(IsAllCaps(core) ? core.ToLowerInvariant() : core);
    }

    // `words` are the latest words, oldest first; the last one was just finished. `startsTyping` says that nothing was
    // typed before the first. `others` has one layout for each other language. Returns null to leave the text alone, and
    // says why in `reason`, without quoting the text.
    public static LayoutFixPlan Decide(IList<TypedWord> words, bool startsTyping, LanguageLayout current,
                                       IList<LanguageLayout> others, UndoneWords undoneWords, out string reason) {
        reason = "no dictionary for this language";
        if (words.Count == 0 || !current.HasDictionary) return null;
        TypedWord last = words[words.Count - 1];
        string shown = OnScreen(last, current);
        reason = "unknown text";
        if (string.IsNullOrEmpty(shown) || HasDigit(shown)) return null;
        reason = "undone or converted with the hotkey before";
        if (last.Forced || undoneWords.Contains(shown)) return null;
        reason = "already a word";
        if (IsWordIn(current, shown)) return null;

        reason = "no match";
        LanguageLayout target = null;
        foreach (LanguageLayout other in others) {
            string text = Intended(last, other);
            if (text == null || text == shown || !IsWordIn(other, text)) continue;
            if (CountLetters(Core(text)) < MinLetters) {
                reason = "too short";
                continue;
            }
            if (target != null) {
                reason = "more than one match";
                return null; // A word in two languages: no way to tell which was meant.
            }
            target = other;
        }
        if (target == null) return null;
        reason = "fixed";

        var plan = new LayoutFixPlan { From = current, To = target, OldText = shown, NewText = Intended(last, target), Word = shown, WordCount = 1 };
        AddEarlierWords(plan, words, startsTyping, undoneWords);
        return plan;
    }

    private static bool HasDigit(string text) {
        foreach (char c in text) if (char.IsDigit(c)) return true;
        return false;
    }

    // Words just before it that were too short or too ambiguous to fix were probably typed in the wrong layout too.
    private static void AddEarlierWords(LayoutFixPlan plan, IList<TypedWord> words, bool startsTyping, UndoneWords undoneWords) {
        int oldest = Math.Max(0, words.Count - 1 - MaxEarlierWords);
        for (int i = words.Count - 2; i >= oldest; i--) {
            string shown = OnScreen(words[i], plan.From);
            string intended = Intended(words[i], plan.To);
            if (string.IsNullOrEmpty(shown) || intended == null || words[i].Forced || undoneWords.Contains(shown)) return;
            if (!IsWordIn(plan.To, intended)) return;
            // A real word in both languages is only suspicious if typing began with it.
            if (IsWordIn(plan.From, shown) && !(i == 0 && startsTyping)) return;
            plan.OldText = shown + " " + plan.OldText;
            plan.NewText = intended + " " + plan.NewText;
            plan.WordCount++;
        }
    }

    // Convert one word to `target` because the user asked, whatever the dictionaries say.
    public static LayoutFixPlan Convert(TypedWord word, LanguageLayout current, LanguageLayout target) {
        string shown = OnScreen(word, current);
        string intended = Intended(word, target);
        if (string.IsNullOrEmpty(shown) || string.IsNullOrEmpty(intended)) return null;
        return new LayoutFixPlan { From = current, To = target, OldText = shown, NewText = intended, Word = shown, WordCount = 1 };
    }
}
