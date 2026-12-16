# 定期ジョブを 1 件の Scheduler tick にまとめる

- Cloud Scheduler には 5 分ごとの `/api/jobs/tick` だけを登録する。各ジョブの cron と旧 Scheduler 名は `ops/job-schedules.tsv` で管理し、bootstrap は tick を作成した後に旧定期ジョブを停止して削除する。
- tick は JST の予定枠を計算し、ジョブごとの枠を DB の `scheduled_job_slot` に原子的に記録してから順番に実行する。同一枠の重複呼び出しは実行せず、日次ジョブは予定時刻を過ぎた同日に次の tick が一度だけ実行する。
- 1 つのジョブが失敗しても残りを実行し、各実行で従来と同じ `job.finished` を記録する。Cloud Scheduler の再試行は引き続き無効にする。個別 route は Cloud Tasks と手動操作のために残す。
- 日次の重いジョブは同じ cron 枠に重ねず、費用見込みには Scheduler 1 件と自動読み取りの設定予算を含める。
