# mybm開発方針

## 参照する指針

作業の前に、判断の対象に応じて固有の指針と共通の指針を確認する。

| 判断の対象 | 固有の指針 | 共通の指針（agent-tasks） |
| --- | --- | --- |
| 画面、操作、表示 | [DESIGN.md](DESIGN.md) | `docs/DESIGN.md` |
| 文書、UIの文言 | なし | `docs/WRITING.md` |
| 技術選定、実装、互換性、保守性 | [ENGINEERING.md](ENGINEERING.md) | `docs/ENGINEERING.md` |

- 優先順位は、ユーザーの明示的な指示、固有の指針と本書、共通の指針の順とする
- agent-tasksから実行する作業では、提供された共通の指針を使う
- 直接作業する場合は、共通の指針の正本を確認する
    - 正本は、同じ親ディレクトリの`agent-tasks/docs/`など、実際に参照できる最新版とする
- 必要な共通の指針を参照できない場合は、該当する判断を進めずに報告する

## 説明エディタ

- 操作と表示の仕様は、[DESIGN.mdの説明エディタ](DESIGN.md#説明エディタ)に従う
- 実装方針は、[ENGINEERING.mdの説明エディタ](ENGINEERING.md#説明エディタ)に従う

## Chrome実機検証

- Chrome拡張機能の変更後は`npm run build`と`npm test`を実行する
- Chrome DevTools MCPを利用できる環境では`npm run test:chrome`も実行する
- 実機テストは専用プロファイルとテストデータを使用する
- 既存プロファイルのブックマークと`chrome.storage.local`を変更しない
- 保存不具合ではService Workerの応答、ストレージ内容、ポップアップのConsoleを確認する
- 実機確認できない項目は完了扱いにせず未確認事項として報告する

## バージョン管理

- Semantic Versioningを基本とする
- 利用者向けの変更を伴う開発作業では、変更完了時にバージョンを更新する
- 個々のコミットや文書のみの変更では更新を必須としない
- 更新は`npm run version:set -- <patch|minor|major|x.y.z>`で行い、manifest.json、package.json、package-lock.jsonを同期する
- 作業報告には更新後のバージョン番号を記載する

| 変更の種類 | バージョン |
| --- | --- |
| 後方互換性を保つ機能追加 | マイナーバージョンを上げる |
| 軽微な改善と不具合修正 | パッチバージョンを上げる |
| 破壊的変更 | 開発段階と互換性への影響を考慮して決める |
