-- In strafes_globals. StrafesNET requests made for visitors who aren't logged in, by UTC day, so their daily share
-- survives restarts.
CREATE TABLE upstream_usage (
    day DATE PRIMARY KEY,
    anonymous_calls INT UNSIGNED NOT NULL
);
