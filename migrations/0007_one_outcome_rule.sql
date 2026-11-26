-- One outcome per attempt, shared by every view and by the CLI (src/cli/outcome.ts).
-- excluded: interrupted, or the harness or host failed. pending: awaiting a verdict.
-- Per-success CPU and energy now use the scored attempts that have a reading,
-- with coverage columns, instead of going null when any success lacks one.
DROP VIEW v_resources;
DROP VIEW v_failures;
DROP VIEW v_category_success;
DROP VIEW v_run_summary;

CREATE VIEW v_run_summary AS
SELECT b.*,
    CASE WHEN b.excluded THEN 'excluded' WHEN b.pending THEN 'pending'
        WHEN b.passed THEN 'passed' ELSE 'failed' END AS outcome
FROM (
    SELECT r.*,
        json_extract(j.response, '$.verdict') AS verdict,
        coalesce(json_extract(j.response, '$.provisional'), 0) AS provisional,
        (r.state = 'interrupted'
            OR coalesce(r.status, '') IN ('infrastructure_failure', 'interrupted')
            OR coalesce(r.failure_class, '') IN ('infrastructure', 'infrastructure_failure', 'interrupted')) AS excluded,
        (r.status = 'awaiting_judge' AND (j.cache_key IS NULL
            OR json_extract(j.response, '$.verdict') = 'unscored')) AS pending,
        (r.status = 'success' OR (r.status = 'awaiting_judge'
            AND json_extract(j.response, '$.verdict') = 'pass')) AS passed
    FROM runs r
    LEFT JOIN run_judgments rj ON rj.run_id = r.id
    LEFT JOIN judgments j ON j.cache_key = rj.cache_key
    WHERE r.attempt = (SELECT max(n.attempt) FROM runs n WHERE n.study = r.study AND n.job = r.job)
) b;

CREATE VIEW v_category_success AS
SELECT study, model, variant, context, category,
    count(*) AS attempts,
    sum(outcome IN ('passed', 'failed')) AS scored,
    sum(outcome = 'passed') AS passes,
    sum(outcome = 'pending') AS pending,
    sum(outcome = 'excluded') AS excluded
FROM v_run_summary
WHERE phase = 'measured' AND state = 'complete'
GROUP BY study, model, variant, context, category;

CREATE VIEW v_failures AS
SELECT study, model, variant, context, failure_class, count(*) AS attempts
FROM v_run_summary
WHERE phase = 'measured' AND state = 'complete' AND failure_class IS NOT NULL
GROUP BY study, model, variant, context, failure_class;

CREATE VIEW v_resources AS
SELECT v.study,
    json_extract(s.definition, '$.device') AS device,
    v.power_modeled,
    v.model, v.variant, v.context,
    count(*) AS attempts,
    sum(v.outcome IN ('passed', 'failed')) AS scored,
    sum(v.outcome = 'passed') AS successes,
    max(v.combined_peak_bytes) AS peak_bytes,
    min(v.available_min_bytes) AS available_min_bytes,
    max(v.peak_temperature_c) AS peak_temperature_c,
    avg(v.wall_ms) AS mean_wall_ms,
    avg(v.cpu_time_ms) AS mean_cpu_ms,
    sum(v.memory_exceeded) AS memory_exceeded,
    sum(v.energy_j) AS energy_j,
    count(v.energy_j) AS energy_reported,
    count(v.cpu_time_ms) AS cpu_reported,
    count(v.energy_j) FILTER (WHERE v.outcome IN ('passed', 'failed')) AS energy_scored,
    count(v.cpu_time_ms) FILTER (WHERE v.outcome IN ('passed', 'failed')) AS cpu_scored,
    sum(v.energy_j) FILTER (WHERE v.outcome IN ('passed', 'failed'))
        / nullif(count(*) FILTER (WHERE v.outcome = 'passed' AND v.energy_j IS NOT NULL), 0) AS joules_per_success,
    sum(v.cpu_time_ms) FILTER (WHERE v.outcome IN ('passed', 'failed')) / 1000.0
        / nullif(count(*) FILTER (WHERE v.outcome = 'passed' AND v.cpu_time_ms IS NOT NULL), 0) AS cpu_seconds_per_success
FROM v_run_summary v
JOIN studies s ON s.id = v.study
WHERE v.phase = 'measured' AND v.state = 'complete'
GROUP BY v.study, device, v.power_modeled, v.model, v.variant, v.context;
