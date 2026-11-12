-- Remote D1 already recorded this migration. Fresh databases need the column before 0004.
ALTER TABLE runs ADD COLUMN power_modeled INTEGER GENERATED ALWAYS AS (coalesce(power_scope LIKE 'modeled:%', 0)) VIRTUAL;
