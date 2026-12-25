//! FNV-1a 64-bit hashing shared by fingerprints and cache keys.

const OFFSET_BASIS: u64 = 0xcbf2_9ce4_8422_2325;
const PRIME: u64 = 0x0000_0100_0000_01b3;

/// Incremental FNV-1a 64-bit hasher.
#[derive(Debug, Clone, Copy)]
pub struct Fnv1a64 {
    state: u64,
}

impl Default for Fnv1a64 {
    fn default() -> Self {
        Self::new()
    }
}

impl Fnv1a64 {
    /// Start hashing from the FNV-1a offset basis.
    #[must_use]
    pub const fn new() -> Self {
        Self { state: OFFSET_BASIS }
    }

    /// Hash the next chunk of bytes in order.
    pub fn update(&mut self, bytes: &[u8]) {
        for byte in bytes {
            self.state ^= u64::from(*byte);
            self.state = self.state.wrapping_mul(PRIME);
        }
    }

    /// Return the final hash value.
    #[must_use]
    pub const fn finish(self) -> u64 {
        self.state
    }
}

/// Hash one buffer with FNV-1a 64-bit.
#[must_use]
pub fn fnv1a64(bytes: &[u8]) -> u64 {
    let mut hash = Fnv1a64::new();
    hash.update(bytes);
    hash.finish()
}
