use super::*;

impl Gateway {
    // ── Config ───────────────────────────────────────────────────────

    pub fn update_theme(&self, name: &str) -> GatewayResult<()> {
        if theme::find(name).is_none() {
            return Err(GatewayError::UnknownTheme(name.to_owned()));
        }
        let config = {
            let mut guard = self.config.write().unwrap_or_else(|e| e.into_inner());
            guard.web_theme = name.to_owned();
            guard.clone()
        };
        config.save()?;
        Ok(())
    }

    pub fn update_torrent_settings(
        &self,
        seed_after_completion: Option<bool>,
        upload_limit_kib: Option<u64>,
    ) -> GatewayResult<()> {
        let (config, stop_seeding) = {
            let mut guard = self.config.write().unwrap_or_else(|e| e.into_inner());
            if let Some(seed) = seed_after_completion {
                guard.seed_after_completion = seed;
            }
            if let Some(limit) = upload_limit_kib {
                guard.upload_limit_kib = limit;
            }
            (guard.clone(), !guard.seed_after_completion)
        };
        config.save()?;
        self.torrent.set_upload_limit(if config.upload_limit_kib == 0 {
            None
        } else {
            Some(config.upload_limit_kib.saturating_mul(1024))
        });
        if stop_seeding {
            self.stop_all_seeding();
        }
        Ok(())
    }
}
