# 文字ブレード v4.0.0 攻略データベース & GitHub Pages 図鑑

公式サイト (`https://tsukuruum.pages.dev/games/moji-blade/` v4.0.0) の物理エンジン（Rapier3D WASM）とフォント形状を直接解析・シミュレーションし、**全4書体（約38,000字）** のタグ付け・数値化・昇順/降順ソート・360°接触マップ可視化を実現した攻略ツールセットです。

## 収録指標（5大軸）

1. **ぶつからなかった時の寿命 (`lifespan_effective`)**
   - `solo_lifespan_sec`: 標準スタジアムで単体回転させた実測寿命（最大60秒）と終了理由（`回転停止` / `転倒` / `場外` / `時間切れ`）。
   - `solo_lifespan_theory_sec`: `physics.js` の抵抗式（`dragTorque` + `airDrag` + `simulationRate`）から算出した理論回転寿命（全文字）。
2. **吸収力・相手攻撃力しきい値 (`absorb_*`)**
   - `retainImpactSpin`（回転減衰のみ下限94%で止め、衝突による回転増加は上限なく保持する仕様）を踏まえ、**順回転 (+1 vs +1) / 逆回転 (+1 vs -1)** × **相手クリティカルなし (`◯` POP体) / 相手クリティカルあり (`文` ゴシック体)** × **相手攻撃力 4段階 (`25% / 50% / 75% / 100%`)** の 2×2×4 条件で実測した平均/最大スピン純増量（Δスピン）・実測吸収確率 (`absorb_best_prob`)・**吸収発動に必要な最低相手攻撃力 (`absorb_min_opp_power`)**・**被クリティカル時Δスピン (`absorb_on_crit_best`)** を収録。
   - さらに全 37,966 文字に対して 360°（72方向）の外周プローブ衝突解析を行い、幾何吸収効率スコア (`geom_absorb_best`) と 36方位マップを算出。
3. **クリティカル率 (`crit_effective`)**
   - `crit_rate_measured`: 実戦衝突交換における実測クリティカル発動率（順回転 / 逆回転別）。
   - `geom_crit_prob` & `crit_tip_count`: `criticalTipPoints` と先端鋭利度・周速度に基づく 360° 幾何クリティカル圏カバー率（全文字）。
4. **バグ文字判定 (`bug_status`, `bug_severity`)**
   - `AXIS_LOCK`（傾かない要塞：慣性テンソル発散）、`NO_ROTATION`（初動自壊：主慣性ゼロ等）、`FLY_AWAY`（初動ぶっ飛び：単体時場外・大飛翔）、および `大跳躍(バウンド)`（高さ 1.5m 超の跳ね）・過去データ履歴（`旧版バグ履歴`）を収録。Phase 2 では検出された全バグ文字（100%）を優先カバーしています。
5. **文字の重量 (`mass`) & 公式ステータス**
   - Rapier3D の剛体総質量（文字本体＋ドライバー軸＋先端）と公式の `スピード` / `パワー` / `バランス`。

## Web 図鑑の便利機能（`docs/`）

- **1クリック攻略ランキング**: 「正常・吸収ランキング」「高火力限定カウンター吸収」「対クリティカル吸収」「クリティカル率」「単体長寿命」「バグ文字まとめ」「最重量」「最軽量」をワンクリックで切り替え可能。
- **URL クエリ同期（Wiki 直リンク対応）**: `?q=伎囈◯文` や `?scope=sim&inc=吸収系&exc=バグ文字&sort=absorb_best_measured&dir=desc` のような URL パラメータが自動同期され、`w.atwiki.jp/moji-blade/` 等から特定文字やランキング画面へ直接リンクできます。
- **3状態タグフィルタ**: タグをクリックして `+必須` → `−除外` → 解除 を切り替え可能。

## ディレクトリ構成

- `docs/` — **GitHub Pages 用静的 Web アプリ**（`index.html`, `style.css`, `app.js`, `.nojekyll`, `data/*.json`）
- `data/moji_blade_master_all.csv` — 全書体・全文字マスター CSV（UTF-8 BOM）
- `data/moji_blade_sim_detailed.csv` — Phase 2 実戦シミュ済み文字の 2×2×4 詳細 CSV
- `scripts/` — 解析・シミュレーション・データ生成スクリプト

## Phase 2（実戦シミュレーション）の追加拡張方法

`data/phase2_sim_results.jsonl` はレジューム対応（追記式）です。Colab 上などで以下を実行すると、既存結果を保持したまま指定文字や件数を追加計測して Web JSON / CSV を再生成できます：

```bash
# 特定文字を追加シミュして再ビルド
python3 scripts/run_pipeline.py --phase2 --resume --phase2-limit 500 --extra-chars "衜,鼛,蒻,卍" --build
```

## GitHub Pages への公開手順（3ステップ）

1. 本フォルダ内の初期化済み Git リポジトリを GitHub の新規リポジトリへ push します（例: `gh repo create moji-blade-explorer --public --source=. --push`）。
2. リポジトリの **Settings → Pages → Build and deployment** で、Source を **Deploy from a branch**、Branch を **`main` / `/docs`** に設定して保存します。
3. 数十秒〜数分で `https://<username>.github.io/moji-blade-explorer/` に公開されます。
