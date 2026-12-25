//! Config defaults, validation bounds, and normalization helpers.

/// Default read-ahead buffer target in MiB.
pub const STREAM_BUFFER_MIB_DEFAULT: u64 = 64;
/// Minimum accepted read-ahead buffer target in MiB.
pub const STREAM_BUFFER_MIB_MIN: u64 = 8;
/// Maximum accepted read-ahead buffer target in MiB.
pub const STREAM_BUFFER_MIB_MAX: u64 = 2048;
/// Maximum accepted seed ratio limit.
pub const SEED_RATIO_LIMIT_MAX: f64 = 1000.0;

/// Clamp a read-ahead buffer setting to the supported range.
#[must_use]
pub fn clamp_stream_buffer_mib(value: u64) -> u64 {
    value.clamp(STREAM_BUFFER_MIB_MIN, STREAM_BUFFER_MIB_MAX)
}

/// Normalize a seed ratio limit: non-finite or non-positive values disable the
/// limit (zero), and valid values are capped at [`SEED_RATIO_LIMIT_MAX`].
#[must_use]
pub fn normalize_seed_ratio_limit(value: f64) -> f64 {
    if value.is_finite() && value > 0.0 { value.min(SEED_RATIO_LIMIT_MAX) } else { 0.0 }
}

/// Convert the KiB/s upload setting into the engine's byte/s cap.
#[must_use]
pub fn upload_limit_bytes(upload_limit_kib: u64) -> Option<u64> {
    if upload_limit_kib == 0 { None } else { Some(upload_limit_kib.saturating_mul(1024)) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamps_and_normalizes_config_values() {
        assert_eq!(STREAM_BUFFER_MIB_DEFAULT, 64);
        assert_eq!(clamp_stream_buffer_mib(0), 8);
        assert_eq!(clamp_stream_buffer_mib(64), 64);
        assert_eq!(clamp_stream_buffer_mib(4096), 2048);
        assert_eq!(normalize_seed_ratio_limit(0.5), 0.5);
        assert_eq!(normalize_seed_ratio_limit(5000.0), 1000.0);
        assert_eq!(normalize_seed_ratio_limit(-1.0), 0.0);
        assert_eq!(normalize_seed_ratio_limit(f64::NAN), 0.0);
        assert_eq!(upload_limit_bytes(0), None);
        assert_eq!(upload_limit_bytes(2), Some(2048));
    }
}
