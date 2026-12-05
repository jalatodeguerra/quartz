//! The global hotkey as a string: `Ctrl+Alt+Space`. Parsing and the canonical spelling, and the
//! W3C key code (`KeyA`, `Digit5`, `Space`, `ArrowUp`, ...) the `global-hotkey` crate takes. Pure, so
//! it is tested on its own. `hotkey.colibri` is the same grammar on the Colibri side (the settings are
//! validated there; this accepts what that gives and is a little more tolerant).

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Hotkey {
    pub ctrl: bool,
    pub alt: bool,
    pub shift: bool,
    pub win: bool,
    /// The canonical name of the key: `A`, `5`, `F9`, `Space`, `Up`, `Comma`, ...
    pub key: String,
}

const NAMED: &[(&str, &str, &str)] = &[
    // canonical, W3C code, aliases separated by `|`
    ("Space", "Space", "spacebar"),
    ("Enter", "Enter", "return"),
    ("Tab", "Tab", ""),
    ("Backspace", "Backspace", ""),
    ("Delete", "Delete", "del"),
    ("Insert", "Insert", "ins"),
    ("Home", "Home", ""),
    ("End", "End", ""),
    ("PageUp", "PageUp", "pgup"),
    ("PageDown", "PageDown", "pgdn"),
    ("Up", "ArrowUp", "arrowup"),
    ("Down", "ArrowDown", "arrowdown"),
    ("Left", "ArrowLeft", "arrowleft"),
    ("Right", "ArrowRight", "arrowright"),
    ("Comma", "Comma", ","),
    ("Period", "Period", "."),
    ("Slash", "Slash", "/"),
    ("Backslash", "Backslash", "\\"),
    ("Semicolon", "Semicolon", ";"),
    ("Quote", "Quote", "'"),
    ("Backquote", "Backquote", "`"),
    ("Minus", "Minus", "-"),
    ("Equal", "Equal", "="),
    ("BracketLeft", "BracketLeft", "["),
    ("BracketRight", "BracketRight", "]"),
];

/// Parses `Ctrl+Alt+Space` (any case; `Control`, `Option`, `Super` and `Meta` are accepted for the
/// modifiers). Needs exactly one key and at least one of Ctrl, Alt or Win: Shift alone, or a bare
/// key, would steal ordinary typing from every program.
pub fn parse(spec: &str) -> Result<Hotkey, String> {
    let mut hk = Hotkey { ctrl: false, alt: false, shift: false, win: false, key: String::new() };
    if spec.trim().is_empty() {
        return Err("the hotkey is empty".into());
    }
    for part in spec.split('+') {
        let token = part.trim();
        if token.is_empty() {
            return Err(format!("`{spec}` has an empty part (a `+` must stand between keys)"));
        }
        let low = token.to_ascii_lowercase();
        let flag = match low.as_str() {
            "ctrl" | "control" => Some(&mut hk.ctrl),
            "alt" | "option" => Some(&mut hk.alt),
            "shift" => Some(&mut hk.shift),
            "win" | "super" | "meta" | "windows" => Some(&mut hk.win),
            _ => None,
        };
        if let Some(flag) = flag {
            if *flag {
                return Err(format!("`{token}` is given twice"));
            }
            *flag = true;
            continue;
        }
        if !hk.key.is_empty() {
            return Err(format!("only one key is allowed, `{}` and `{token}` are two", hk.key));
        }
        hk.key = canonical_key(&low).ok_or_else(|| format!("`{token}` is not a key a hotkey can use"))?;
    }
    if hk.key.is_empty() {
        return Err("the hotkey has no key, only modifiers".into());
    }
    if !(hk.ctrl || hk.alt || hk.win) {
        return Err("the hotkey needs Ctrl, Alt or Win (Shift alone would take over typing)".into());
    }
    Ok(hk)
}

fn canonical_key(low: &str) -> Option<String> {
    let mut chars = low.chars();
    if let (Some(c), None) = (chars.next(), chars.next()) {
        if c.is_ascii_alphanumeric() {
            return Some(c.to_ascii_uppercase().to_string());
        }
    }
    if let Some(n) = low.strip_prefix('f').and_then(|n| n.parse::<u32>().ok()) {
        if (1..=24).contains(&n) && !low.starts_with("f0") {
            return Some(format!("F{n}"));
        }
    }
    for (canonical, _, aliases) in NAMED {
        if canonical.to_ascii_lowercase() == low || aliases.split('|').any(|a| !a.is_empty() && a == low) {
            return Some((*canonical).to_string());
        }
    }
    None
}

impl Hotkey {
    /// `Ctrl+Alt+Shift+Win+Key`, always in this order.
    #[allow(dead_code)]
    pub fn canonical(&self) -> String {
        let mut out = String::new();
        for (on, name) in [(self.ctrl, "Ctrl"), (self.alt, "Alt"), (self.shift, "Shift"), (self.win, "Win")] {
            if on {
                out.push_str(name);
                out.push('+');
            }
        }
        out.push_str(&self.key);
        out
    }

    /// The W3C `KeyboardEvent.code` of the key.
    pub fn code_name(&self) -> String {
        let key = self.key.as_str();
        let mut chars = key.chars();
        if let (Some(c), None) = (chars.next(), chars.next()) {
            return if c.is_ascii_digit() { format!("Digit{c}") } else { format!("Key{c}") };
        }
        if key.starts_with('F') && key[1..].chars().all(|c| c.is_ascii_digit()) {
            return key.to_string();
        }
        NAMED.iter().find(|(c, _, _)| *c == key).map(|(_, code, _)| (*code).to_string()).unwrap_or_else(|| key.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn canon(s: &str) -> Result<String, String> {
        parse(s).map(|h| h.canonical())
    }

    #[test]
    fn parses_and_canonicalises() {
        assert_eq!(canon("Ctrl+Alt+Space").unwrap(), "Ctrl+Alt+Space");
        assert_eq!(canon("alt+ctrl+SPACE").unwrap(), "Ctrl+Alt+Space");
        assert_eq!(canon("control + shift + k").unwrap(), "Ctrl+Shift+K");
        assert_eq!(canon("Win+Shift+f9").unwrap(), "Shift+Win+F9");
        assert_eq!(canon("Ctrl+Alt+,").unwrap(), "Ctrl+Alt+Comma");
        assert_eq!(canon("Ctrl+Alt+Left").unwrap(), "Ctrl+Alt+Left");
        assert_eq!(canon("Ctrl+5").unwrap(), "Ctrl+5");
    }

    #[test]
    fn refuses_the_unusable() {
        for bad in ["", "Space", "Shift+A", "Ctrl+Shift", "Ctrl+A+B", "Ctrl+Ctrl+A", "Ctrl++", "Ctrl+Nope", "Ctrl+F0", "Ctrl+F25", "Ctrl+Esc", "+A"] {
            assert!(parse(bad).is_err(), "{bad} should be refused");
        }
    }

    #[test]
    fn w3c_codes() {
        let code = |s: &str| parse(s).unwrap().code_name();
        assert_eq!(code("Ctrl+A"), "KeyA");
        assert_eq!(code("Ctrl+7"), "Digit7");
        assert_eq!(code("Ctrl+F12"), "F12");
        assert_eq!(code("Ctrl+Alt+Space"), "Space");
        assert_eq!(code("Ctrl+Up"), "ArrowUp");
        assert_eq!(code("Ctrl+["), "BracketLeft");
        assert_eq!(code("Alt+PageDown"), "PageDown");
    }

    #[test]
    fn flags() {
        let h = parse("Ctrl+Alt+Shift+Win+X").unwrap();
        assert!(h.ctrl && h.alt && h.shift && h.win);
        assert_eq!(h.key, "X");
    }
}
