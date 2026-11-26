-- A provisional verdict (judge not yet calibrated) now counts as scored, so judged
-- cases no longer drop out of every success count. `provisional` stays on each row,
-- and reports mark the numbers as uncalibrated. Partial and fail verdicts are failures.
DROP VIEW v_run_summary;

CREATE VIEW v_run_summary AS
SELECT r.*,
    json_extract(j.response, '$.verdict') AS verdict,
    coalesce(json_extract(j.response, '$.provisional'), 0) AS provisional,
    (r.status = 'awaiting_judge' AND (j.cache_key IS NULL
        OR json_extract(j.response, '$.verdict') = 'unscored')) AS pending,
    (r.status = 'success' OR (r.status = 'awaiting_judge'
        AND json_extract(j.response, '$.verdict') = 'pass')) AS passed
FROM runs r
LEFT JOIN run_judgments rj ON rj.run_id = r.id
LEFT JOIN judgments j ON j.cache_key = rj.cache_key
WHERE r.attempt = (SELECT max(n.attempt) FROM runs n WHERE n.study = r.study AND n.job = r.job);
