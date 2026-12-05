//! The Windows accent colour, made readable. Windows hands out one colour whatever the theme; used
//! as text on the dark background it can be too dark, on the light one too bright. `variants` moves it
//! (towards white or black, keeping the hue) until it reaches a contrast the page can read, once for
//! each theme, plus the colour of text that sits on top of the accent (buttons).

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rgb(pub u8, pub u8, pub u8);

/// The page's backgrounds (`--bg` of the two themes in app.css); the accent must read on them.
pub const DARK_BG: Rgb = Rgb(0x1E, 0x1F, 0x22);
pub const LIGHT_BG: Rgb = Rgb(0xFF, 0xFF, 0xFF);
/// The text colours the app already uses on top of its accent (`--on-acc`).
pub const DARK_TEXT: Rgb = Rgb(0x0B, 0x1F, 0x1C);
pub const LIGHT_TEXT: Rgb = Rgb(0xFF, 0xFF, 0xFF);
/// WCAG: 4.5 for text. The accent is also used for small icons and text, so aim for this.
pub const MIN_CONTRAST: f64 = 4.5;

impl Rgb {
    pub fn hex(self) -> String {
        format!("#{:02X}{:02X}{:02X}", self.0, self.1, self.2)
    }
}

/// The registry's `AccentColor` (and `ColorizationColor`) DWORD is `0xAABBGGRR`.
pub fn from_abgr(value: u32) -> Rgb {
    Rgb((value & 0xFF) as u8, ((value >> 8) & 0xFF) as u8, ((value >> 16) & 0xFF) as u8)
}

fn channel(c: u8) -> f64 {
    let c = c as f64 / 255.0;
    if c <= 0.03928 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
}

pub fn luminance(c: Rgb) -> f64 {
    0.2126 * channel(c.0) + 0.7152 * channel(c.1) + 0.0722 * channel(c.2)
}

pub fn contrast(a: Rgb, b: Rgb) -> f64 {
    let (la, lb) = (luminance(a), luminance(b));
    let (hi, lo) = if la > lb { (la, lb) } else { (lb, la) };
    (hi + 0.05) / (lo + 0.05)
}

fn mix(c: Rgb, target: u8, t: f64) -> Rgb {
    let m = |v: u8| ((v as f64) + (target as f64 - v as f64) * t).round().clamp(0.0, 255.0) as u8;
    Rgb(m(c.0), m(c.1), m(c.2))
}

/// `c` moved towards white (on a dark background) or black (on a light one) in small steps until it
/// reaches `min` contrast against `bg`. A colour that already does is returned unchanged.
pub fn readable_on(c: Rgb, bg: Rgb, min: f64) -> Rgb {
    if contrast(c, bg) >= min {
        return c;
    }
    let target = if luminance(bg) < 0.5 { 255 } else { 0 };
    for step in 1..=100 {
        let candidate = mix(c, target, step as f64 / 100.0);
        if contrast(candidate, bg) >= min {
            return candidate;
        }
    }
    Rgb(target, target, target)
}

/// The text colour with the better contrast on the accent: the app's dark green-black or white.
pub fn on_accent(accent: Rgb) -> Rgb {
    if contrast(accent, DARK_TEXT) >= contrast(accent, LIGHT_TEXT) { DARK_TEXT } else { LIGHT_TEXT }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Variants {
    pub dark: String,
    pub light: String,
    pub on_dark: String,
    pub on_light: String,
}

pub fn variants(accent: Rgb) -> Variants {
    let dark = readable_on(accent, DARK_BG, MIN_CONTRAST);
    let light = readable_on(accent, LIGHT_BG, MIN_CONTRAST);
    Variants { dark: dark.hex(), light: light.hex(), on_dark: on_accent(dark).hex(), on_light: on_accent(light).hex() }
}

impl Variants {
    pub fn json(&self) -> String {
        format!(
            "{{\"dark\":\"{}\",\"light\":\"{}\",\"on_dark\":\"{}\",\"on_light\":\"{}\"}}",
            self.dark, self.light, self.on_dark, self.on_light
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registry_value_is_abgr() {
        // Windows' default blue 0078D4 is stored as ff d47800.
        assert_eq!(from_abgr(0xFFD47800), Rgb(0x00, 0x78, 0xD4));
        assert_eq!(from_abgr(0xFF0000FF), Rgb(0xFF, 0, 0));
    }

    #[test]
    fn contrast_is_the_wcag_ratio() {
        assert!((contrast(Rgb(0, 0, 0), Rgb(255, 255, 255)) - 21.0).abs() < 1e-9);
        assert!((contrast(Rgb(255, 255, 255), Rgb(255, 255, 255)) - 1.0).abs() < 1e-9);
    }

    #[test]
    fn dark_accent_is_lightened_on_dark_and_kept_on_light() {
        let navy = Rgb(0x10, 0x20, 0x80);
        assert!(contrast(navy, DARK_BG) < MIN_CONTRAST);
        let v = variants(navy);
        let dark = from_hex(&v.dark);
        assert!(contrast(dark, DARK_BG) >= MIN_CONTRAST);
        assert!(luminance(dark) > luminance(navy));
        assert_eq!(v.light, navy.hex(), "already readable on white");
    }

    #[test]
    fn bright_accent_is_darkened_on_light() {
        let yellow = Rgb(0xFF, 0xE0, 0x30);
        let v = variants(yellow);
        assert!(contrast(from_hex(&v.light), LIGHT_BG) >= MIN_CONTRAST);
        assert_eq!(v.dark, yellow.hex());
        assert_eq!(v.on_dark, DARK_TEXT.hex(), "dark text on a bright accent");
    }

    #[test]
    fn text_on_accent_is_the_readable_one() {
        assert_eq!(on_accent(Rgb(0x00, 0x00, 0x80)), LIGHT_TEXT);
        assert_eq!(on_accent(Rgb(0x2D, 0xD4, 0xBF)), DARK_TEXT);
        for c in [Rgb(0, 120, 212), Rgb(200, 30, 30), Rgb(255, 140, 0), Rgb(128, 128, 128)] {
            let v = variants(c);
            assert!(contrast(from_hex(&v.dark), from_hex(&v.on_dark)) >= 4.5, "{c:?}");
            assert!(contrast(from_hex(&v.light), from_hex(&v.on_light)) >= 4.5, "{c:?}");
        }
    }

    #[test]
    fn extremes_become_gray() {
        let black = readable_on(Rgb(0, 0, 0), DARK_BG, MIN_CONTRAST);
        assert!(contrast(black, DARK_BG) >= MIN_CONTRAST && black.0 == black.1 && black.1 == black.2);
        let white = readable_on(Rgb(255, 255, 255), LIGHT_BG, MIN_CONTRAST);
        assert!(contrast(white, LIGHT_BG) >= MIN_CONTRAST && white.0 == white.1 && white.1 == white.2);
    }

    fn from_hex(h: &str) -> Rgb {
        let n = u32::from_str_radix(&h[1..], 16).unwrap();
        Rgb((n >> 16) as u8, (n >> 8) as u8, n as u8)
    }

    #[test]
    fn json_shape() {
        let j = variants(Rgb(0x2D, 0xD4, 0xBF)).json();
        assert!(j.starts_with("{\"dark\":\"#2DD4BF\""));
        assert!(j.contains("\"on_light\""));
    }
}
