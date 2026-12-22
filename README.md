# NoteSheet — V1 Phase 1（土台・安全・座標・ライブラリ画面）

iPad（Safari / PWA）＋ Apple Pencil ＋ 外付けキーボード（65% Windows配列含む）向けに設計された、
**完全ローカル保存（サーバーなし）・低遅延優先ノートアプリ**の **Phase 1 実装パッケージ**です。

ビルドツール（npm / webpack 等）は不要で、素の ES Modules 構成のままローカルサーバーや GitHub Pages で動作します。

---

## Phase 1 で実装済みの機能

- **PWA殻 & Safari / iPadOS 防御**
  - `standalone` 起動モード自動判定（通常Safariタブで開いた際の分離・削除リスク警告バナー）
  - `navigator.storage.persist()` 要求・残容量 `estimate()` 診断パネル
  - Service Worker（`sw.js`）によるアプリ殻キャッシュ（IndexedDBとは完全分離／保存フラッシュ後に手動切替）
  - 強制終了検知用の軽量変更ジャーナル（`journal`）
  - `BroadcastChannel` による同一ノートの複数タブ・Split View 2窓同時編集の排他保護（閲覧モード退避）
- **ストレージ抽象化アダプタ & 3段階バックアップ**
  - `src/storage/storage_adapter.js` 経由のアクセス（将来的なネイティブ殻移行の差し替え窓口）
  - **差分バックアップ (JSON)** ／ **軽量バックアップ (PDF除外・再紐づけ対応 JSON)** ／ **完全バックアップ (ZIP / 無圧縮STORE・CRC-32検証付き)**
  - 復元前の構造バリデーション・統合/全置換選択・**元PDFの再紐づけUI**
- **多階層フォルダ & タグ対応ライブラリ画面**
  - 多階層フォルダ（循環移動防止付き）、タグ絞り込み、検索、複製、ゴミ箱（復元・完全削除）
  - PDF取り込み（SHA-256ハッシュ重複排除＋ページメタ保存）
- **論理座標エンジン & 2層Canvasエディタ**
  - 回転正規化済みページ論理座標系（`coords.js`）・Split View/回転時の画面中央維持
  - 確定層＋ライブインク層の2層Canvas描画（基本4ペン種＋ストローク消しゴム＋Undo/Redo）
  - `pointerType` 厳格分岐によるパーム抑制・2本指ピンチズーム/パン
  - 可動ドックツールバー（初期値＝右手ペン前提の左端縦、設定で右/上/下に切替可）
  - `Ctrl` 基準・IME変換保護付きキーボード操作（`Ctrl+Z` / `Ctrl+Y` / `Ctrl+0` / 矢印ページ移動 / `P` `H` `E` `V`）
  - ページ追加・並替・複製・削除、基本3レイヤーの表示/ロック切替

---

## 次フェーズ（Phase 2〜5）で追加予定

- **Phase 2**：最大25レイヤーの3層事前合成キャッシュ（自由追加・並替・不透明度）、2段階自動筆跡補正（角保持スムージング）、図形自動清書（Hold-to-snap）、消去対象を自分で選べる消しゴムフィルター
- **Phase 3**：Markdown / 数式 / 表 / チェックリストブロック、プレーンテキスト貼付デフォルト、`Ctrl`基準ショートカット拡張、コマンドパレット＆ユーザー自作コマンドビルダー
- **Phase 4**：縦連続表示／通常見開き／任意ピックアップ横並び（`savedViews`）、全ページグリッド、赤シート（レイヤー＋Markdown伏せ字＋補助赤フィルターシート）
- **Phase 5**：選択／全体 × 複数形式（PDF / PNG / JSON / CSV / ZIP）逐次ストリーミング出力

---

## ローカル起動・確認手順（Windows / VS Code / PowerShell）

`index.html` は ES Modules を使っているため、`file://` で直接開くと動作しません。ローカルHTTPサーバー経由で開いてください。

### 方法1：PowerShell + Python 簡易サーバー
```powershell
cd path\to\notesheet
py -m http.server 8000
```
ブラウザで `http://localhost:8000` を開きます。

### 方法2：VS Code Live Server 拡張
`notesheet` フォルダを VS Code で開き、`index.html` を右クリック → **Open with Live Server**。

### 単体テスト（Node.js がある場合）
```powershell
node tests/run_tests.mjs
```

---

## iPad Safari で「ホーム画面に追加」する手順

1. このフォルダを **GitHub Pages（HTTPS）** 等の静的ホスティングへ公開する
2. iPad の **Safari** で公開URLを開く
3. **共有ボタン → ホーム画面に追加** を選ぶ
4. ホーム画面アイコンから起動し、**設定 → 保存診断** で「ホーム画面アプリ (PWA)」「ストレージ永続化」の状態を確認する

> ※ PDFファイル本文のレンダリングも完全オフラインで使いたい場合は、`vendor/pdfjs/README.md` の手順に沿って `pdf.mjs` と `pdf.worker.mjs` を配置してください。未配置のままでもノート・手書き・PDF取り込み＆バックアップ・再紐づけはそのまま動作します。

---

## ディレクトリ構成の概要

- `src/app/` : 起動・ライフサイクル・ルーター・SW安全更新
- `src/state/` : UI非依存の状態ストア・未バックアップ変更追跡
- `src/storage/` : IndexedDBスキーマ・各Repo・抽象アダプタ・排他ロック・ZIP/3段階バックアップ
- `src/engine/` : 論理座標・メモリ予算LRU・2層Canvas・筆圧インク・履歴スタック・PDFアダプタ
- `src/input/` : Apple Pencil/指/マウス分離・キーボード（IME保護）
- `src/ui/` : ライブラリ・エディタ・設定・共通ダイアログ
- `tests/` : 純ロジックの自動テスト
