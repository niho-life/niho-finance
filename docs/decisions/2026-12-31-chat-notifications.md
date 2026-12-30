# チャットへの通知（#526）

通知ジョブが試し送信と通常の送信を直列に処理する。候補が失敗した場合は従来の送り先を維持する。送信待ちには出来事の識別子と種類を保存し、再送には同じ識別子を使う。時間切れや送信後の記録失敗では重複を許容する。明示的な停止や機能のオフでは未送信分を対象外にする。

Teams は .logic.azure.com と .api.powerplatform.com の接尾辞を許可する。公式の説明にホスト名の記載が見つからず、実物で未確認。PR にもこの制約を記載する。

手順は [Slack](https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks/)・[Google Chat](https://developers.google.com/workspace/chat/quickstart/webhooks)・[Teams](https://learn.microsoft.com/en-us/microsoftteams/platform/webhooks-and-connectors/how-to/connectors-using)・[Chatwork](https://developer.chatwork.com/reference/post-rooms-room_id-messages) を参照する。
