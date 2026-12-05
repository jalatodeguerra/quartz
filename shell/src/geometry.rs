//! Where the quick-capture window goes: centred on the monitor the mouse is on.

/// A rectangle in physical desktop pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: u32,
    pub h: u32,
}

impl Rect {
    pub fn contains(&self, px: i32, py: i32) -> bool {
        px >= self.x && py >= self.y && (px as i64) < self.x as i64 + self.w as i64 && (py as i64) < self.y as i64 + self.h as i64
    }
}

/// The index of the monitor under the cursor, else (a cursor on no monitor, or unknown) the first.
pub fn monitor_at(monitors: &[Rect], cursor: Option<(i32, i32)>) -> Option<usize> {
    if monitors.is_empty() {
        return None;
    }
    cursor.and_then(|(x, y)| monitors.iter().position(|m| m.contains(x, y))).or(Some(0))
}

/// The top-left corner of a `w` x `h` window centred in `area` (a little above the middle, where the
/// eye rests), never outside the area.
pub fn centered(area: Rect, w: u32, h: u32) -> (i32, i32) {
    let x = area.x as i64 + (area.w as i64 - w as i64) / 2;
    let y = area.y as i64 + (area.h as i64 - h as i64) * 2 / 5;
    let x = x.clamp(area.x as i64, (area.x as i64 + area.w as i64 - w as i64).max(area.x as i64));
    let y = y.clamp(area.y as i64, (area.y as i64 + area.h as i64 - h as i64).max(area.y as i64));
    (x as i32, y as i32)
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: Rect = Rect { x: 0, y: 0, w: 1920, h: 1080 };
    const B: Rect = Rect { x: -1280, y: 100, w: 1280, h: 1024 };

    #[test]
    fn cursor_picks_the_monitor() {
        assert_eq!(monitor_at(&[A, B], Some((100, 100))), Some(0));
        assert_eq!(monitor_at(&[A, B], Some((-5, 500))), Some(1));
        assert_eq!(monitor_at(&[A, B], Some((5000, 5000))), Some(0));
        assert_eq!(monitor_at(&[A, B], None), Some(0));
        assert_eq!(monitor_at(&[], Some((0, 0))), None);
    }

    #[test]
    fn centres_on_it() {
        assert_eq!(centered(A, 520, 220), (700, 344));
        let (x, y) = centered(B, 520, 220);
        assert_eq!(x, -1280 + 380);
        assert!(y > 100 && y < 100 + 1024 - 220);
    }

    #[test]
    fn a_window_bigger_than_the_screen_stays_at_the_corner() {
        assert_eq!(centered(Rect { x: 10, y: 20, w: 300, h: 100 }, 520, 220), (10, 20));
    }
}
