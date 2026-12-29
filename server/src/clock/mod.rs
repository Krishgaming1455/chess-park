use shakmaty::Color;
use std::time::Instant;

pub const LAG_ALLOWANCE_MS: i64 = 150;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TimeControlSpec {
    pub name: &'static str,
    pub category: &'static str,
    pub base_ms: i64,
    pub increment_ms: i64,
    pub is_unlimited: bool,
}

impl TimeControlSpec {
    pub fn parse(tc: &str) -> Option<Self> {
        match tc {
            "1+0" => Some(Self {
                name: "1+0",
                category: "bullet",
                base_ms: 60_000,
                increment_ms: 0,
                is_unlimited: false,
            }),
            "3+0" => Some(Self {
                name: "3+0",
                category: "blitz",
                base_ms: 180_000,
                increment_ms: 0,
                is_unlimited: false,
            }),
            "5+0" => Some(Self {
                name: "5+0",
                category: "blitz",
                base_ms: 300_000,
                increment_ms: 0,
                is_unlimited: false,
            }),
            "10+0" => Some(Self {
                name: "10+0",
                category: "rapid",
                base_ms: 600_000,
                increment_ms: 0,
                is_unlimited: false,
            }),
            "15+10" => Some(Self {
                name: "15+10",
                category: "rapid",
                base_ms: 900_000,
                increment_ms: 10_000,
                is_unlimited: false,
            }),
            "unlimited" => Some(Self {
                name: "unlimited",
                category: "unlimited",
                base_ms: 0,
                increment_ms: 0,
                is_unlimited: true,
            }),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClockMoveOutcome {
    Ok {
        white_ms: i64,
        black_ms: i64,
    },
    Timeout {
        loser: Color,
        white_ms: i64,
        black_ms: i64,
    },
}

#[derive(Debug, Clone)]
pub struct GameClock {
    pub spec: TimeControlSpec,
    pub white_ms: i64,
    pub black_ms: i64,
    pub turn_started_at: Option<Instant>,
    pub turn: Color,
    pub ply: usize,
}

impl GameClock {
    pub fn new(spec: TimeControlSpec) -> Self {
        Self::new_with_times(spec, spec.base_ms, spec.base_ms, Color::White)
    }

    pub fn new_with_times(
        spec: TimeControlSpec,
        white_ms: i64,
        black_ms: i64,
        turn: Color,
    ) -> Self {
        Self {
            spec,
            white_ms,
            black_ms,
            turn_started_at: None,
            turn,
            ply: 0,
        }
    }

    pub fn restore(
        spec: TimeControlSpec,
        white_ms: i64,
        black_ms: i64,
        turn: Color,
        ply: usize,
        boot_now: Instant,
    ) -> Self {
        let turn_started_at = if !spec.is_unlimited && ply >= 2 {
            Some(boot_now)
        } else {
            None
        };
        Self {
            spec,
            white_ms: white_ms.max(0),
            black_ms: black_ms.max(0),
            turn_started_at,
            turn,
            ply,
        }
    }

    pub fn on_move(&mut self, now: Instant) -> ClockMoveOutcome {
        if self.spec.is_unlimited {
            self.ply += 1;
            self.turn = !self.turn;
            return ClockMoveOutcome::Ok {
                white_ms: self.white_ms,
                black_ms: self.black_ms,
            };
        }

        if self.ply < 2 {
            self.ply += 1;
            self.turn = !self.turn;
            if self.ply == 2 {
                self.turn_started_at = Some(now);
            }
            return ClockMoveOutcome::Ok {
                white_ms: self.white_ms,
                black_ms: self.black_ms,
            };
        }

        let elapsed_ms = self
            .turn_started_at
            .map(|started| now.saturating_duration_since(started).as_millis() as i64)
            .unwrap_or(0);
        let lag_comp = elapsed_ms.min(LAG_ALLOWANCE_MS);
        let deduct_ms = (elapsed_ms - lag_comp).max(0);

        let active_ms = match self.turn {
            Color::White => &mut self.white_ms,
            Color::Black => &mut self.black_ms,
        };

        let after_deduct = *active_ms - deduct_ms;
        if after_deduct <= 0 {
            *active_ms = 0;
            return ClockMoveOutcome::Timeout {
                loser: self.turn,
                white_ms: self.white_ms,
                black_ms: self.black_ms,
            };
        }

        *active_ms = after_deduct + self.spec.increment_ms;
        self.ply += 1;
        self.turn = !self.turn;
        self.turn_started_at = Some(now);

        ClockMoveOutcome::Ok {
            white_ms: self.white_ms,
            black_ms: self.black_ms,
        }
    }

    pub fn check_timeout(&mut self, now: Instant) -> Option<Color> {
        if self.spec.is_unlimited || self.ply < 2 {
            return None;
        }
        let elapsed_ms = self
            .turn_started_at
            .map(|started| now.saturating_duration_since(started).as_millis() as i64)
            .unwrap_or(0);

        let active_ms = match self.turn {
            Color::White => &mut self.white_ms,
            Color::Black => &mut self.black_ms,
        };

        if elapsed_ms > *active_ms + LAG_ALLOWANCE_MS {
            *active_ms = 0;
            Some(self.turn)
        } else {
            None
        }
    }

    pub fn snapshot(&self, now: Instant) -> (i64, i64) {
        if self.spec.is_unlimited || self.ply < 2 {
            return (self.white_ms, self.black_ms);
        }
        let elapsed_ms = self
            .turn_started_at
            .map(|started| now.saturating_duration_since(started).as_millis() as i64)
            .unwrap_or(0);
        let lag_comp = elapsed_ms.min(LAG_ALLOWANCE_MS);
        let deduct_ms = (elapsed_ms - lag_comp).max(0);

        match self.turn {
            Color::White => ((self.white_ms - deduct_ms).max(0), self.black_ms),
            Color::Black => (self.white_ms, (self.black_ms - deduct_ms).max(0)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn ply_less_than_two_is_free() {
        let spec = TimeControlSpec::parse("3+0").unwrap();
        let mut clock = GameClock::new(spec);
        let t0 = Instant::now();

        let res0 = clock.on_move(t0 + Duration::from_secs(10));
        assert_eq!(
            res0,
            ClockMoveOutcome::Ok {
                white_ms: 180_000,
                black_ms: 180_000
            }
        );

        let res1 = clock.on_move(t0 + Duration::from_secs(20));
        assert_eq!(
            res1,
            ClockMoveOutcome::Ok {
                white_ms: 180_000,
                black_ms: 180_000
            }
        );
        assert!(clock.turn_started_at.is_some());
    }

    #[test]
    fn lag_allowance_of_150ms_is_applied() {
        let spec = TimeControlSpec::parse("15+10").unwrap();
        let mut clock = GameClock::new(spec);
        let t0 = Instant::now();

        clock.on_move(t0);
        clock.on_move(t0);
        // White moves after 1150ms -> 150ms lag allowance -> 1000ms deducted + 10000ms increment
        let res2 = clock.on_move(t0 + Duration::from_millis(1150));
        assert_eq!(
            res2,
            ClockMoveOutcome::Ok {
                white_ms: 909_000,
                black_ms: 900_000
            }
        );
    }

    #[test]
    fn timeout_triggers_when_clock_exhausted() {
        let spec = TimeControlSpec::parse("1+0").unwrap();
        let mut clock = GameClock::new(spec);
        let t0 = Instant::now();

        clock.on_move(t0);
        clock.on_move(t0);
        assert_eq!(clock.check_timeout(t0 + Duration::from_millis(60_100)), None);
        assert_eq!(
            clock.check_timeout(t0 + Duration::from_millis(60_200)),
            Some(Color::White)
        );
        assert_eq!(clock.white_ms, 0);
    }

    #[test]
    fn black_to_move_custom_fen_deducts_black_clock_after_two_free_plies() {
        let spec = TimeControlSpec::parse("5+0").unwrap();
        let mut clock = GameClock::new_with_times(spec, 60_000, 120_000, Color::Black);
        let t0 = Instant::now();

        // Ply 0 (Black) & Ply 1 (White) are free
        assert_eq!(
            clock.on_move(t0 + Duration::from_secs(5)),
            ClockMoveOutcome::Ok {
                white_ms: 60_000,
                black_ms: 120_000
            }
        );
        assert_eq!(
            clock.on_move(t0 + Duration::from_secs(10)),
            ClockMoveOutcome::Ok {
                white_ms: 60_000,
                black_ms: 120_000
            }
        );
        assert_eq!(clock.turn, Color::Black);

        // Ply 2 (Black) spends 2150ms -> 2000ms deducted from Black's clock, not White's
        let res2 = clock.on_move(t0 + Duration::from_millis(12_150));
        assert_eq!(
            res2,
            ClockMoveOutcome::Ok {
                white_ms: 60_000,
                black_ms: 118_000
            }
        );
    }
}
