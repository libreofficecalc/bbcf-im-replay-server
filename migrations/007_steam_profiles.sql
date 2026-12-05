-- Steam names and avatars for the website (2026-12-05), backend/steam_profiles.py.
--
-- A replay keeps at most 18 characters of a player's name ("this is not a ..."), and no avatar.
-- The mod asks the Steam client; the website asks Steam's public profile page
-- (steamcommunity.com/profiles/<id>?xml=1, no API key), once per player per week, and keeps the
-- answer here. avatar = the image's hash (avatars.steamstatic.com/<hash>_medium.jpg).
-- aliases = their last names on Steam (steamcommunity.com/profiles/<id>/ajaxaliases, up to 10, a JSON
-- list): completes the names the game cut, the current one and the ones they played as before.
-- ok = 0: Steam had no public profile for the id (asked again after a day).
CREATE TABLE IF NOT EXISTS steam_profiles (
  steamid64 BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  name VARCHAR(64) NULL,
  avatar CHAR(40) NULL,
  aliases TEXT NULL,
  ok TINYINT NOT NULL DEFAULT 1,
  fetched DATETIME NOT NULL
) ENGINE=InnoDB;
ALTER TABLE steam_profiles ADD COLUMN IF NOT EXISTS aliases TEXT NULL AFTER avatar;
