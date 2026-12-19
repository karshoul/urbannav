# UrbanNav+ Graph Builder

Deterministic OSM road-graph extraction, graph construction, connectivity
validation and routing/benchmark toolkit for the Cần Thơ pilot area. Runs on
**Node.js >= 20.17** with ESM JavaScript (no build/transpile step).

> **Trạng thái triển khai**
> - M1–M2: khung dự án, hằng số, I/O atomic và stage `extract` — đã chạy thực tế.
> - M3: `build-graph`, `connectivity`, `validate` và bộ test — đã hoàn thành.
> - M4: min-heap, `cost.js` (Flood/Construction/Shade), `routing.js`
>   (Dijkstra/A*, CSR, nearestNode), `benchmark.js` và test — đã hoàn thành.
> - Pha 2 (bước dữ liệu & cost adapter): dataset kịch bản ngập/thi công,
>   `overlays.js` (validate, match deterministic, `ModifierLayers`) và test — đã hoàn thành.

## Bất biến bắt buộc

1. **Không ghi/sửa/xoá bất kỳ file nào trong `data/raw/`** — đặc biệt
   `data/raw/vietnam-latest.osm.pbf`. `src/io.js` từ chối mọi đường dẫn output
   nằm trong `data/raw/` (`assertSafeOutputPath`).
2. Mọi output ghi ra `data/osm/` (hoặc `--out-dir` chỉ định), tên file cố định,
   ghi atomic qua file tạm cùng thư mục rồi rename; chạy lại không sinh rác.
3. Nội dung output xác định (deterministic): way/node/cạnh được sort theo quy
   tắc cố định; JSON không có timestamp ngẫu nhiên (dùng `SOURCE_DATE_EPOCH`
   để tái lập hoàn toàn `generatedAt`).
4. Các stage tách bạch: (a) extract → (b) build graph → (c) connectivity/validate
   → (d) routing & benchmark.

## Cài đặt

```powershell
cd scripts/graph-builder
npm install
```

Dependency runtime duy nhất: `osm-pbf-parser@2.3.0` (pure JS, chạy được trên
Node 20.17; không dùng `@osmix/pbf` vì gói này yêu cầu Node >= 24).

## Cấu trúc

```text
scripts/graph-builder/
  package.json          # ESM, scripts, dependency pin
  package-lock.json
  README.md
  src/
    constants.js        # bbox, buffer, highway whitelist, bảng tốc độ, ngưỡng ngập
    io.js               # đọc/ghi JSON atomic, chặn ghi vào data/raw, log
    extract.js          # (a) osmium hoặc streaming PBF 2-pass
    build-graph.js      # (b) dựng cantho_graph.json + graph_stats.json
    connectivity.js     # (c) thư viện WCC/SCC lặp, phát hiện đảo, lọc component
    validate.js         # (c) kiểm tra schema/invariant + báo cáo graph_validation.json
    heap.js             # (d) binary min-heap, lazy deletion, tie-break xác định
    cost.js             # (d) EdgeCostFn/defaultEdgeCost: Flood/Construction/Shade
    routing.js          # (d) buildRouter (CSR), nearestNode, Dijkstra, A*
    overlays.js         # Pha 2: validate/match kịch bản ngập & thi công, ModifierLayers, cost adapter
    benchmark.js        # (d) PRNG mulberry32, benchmark Dijkstra vs A*
  test/
    helpers.js
    graph.test.js
    oneway.test.js
    connectivity.test.js
    routing.test.js
    overlays.test.js
```

Dataset đầu vào/kịch bản thực nghiệm (không nằm trong `data/raw/`):

| File | Ý nghĩa |
|---|---|
| `data/flood/cantho_flood_scenarios.json` | Dataset kịch bản ngập thực nghiệm: `dry_baseline`, `tide_moderate`, `tide_peak_2025` |
| `data/construction/cantho_construction_events.json` | Sự kiện rào chắn/thi công bổ sung ngoài 410 cạnh `highway=construction` |

Output sinh ra trong `data/osm/` (không nằm trong `data/raw/`):

| File | Ý nghĩa |
|---|---|
| `cantho_extract.json` | Kết quả cắt dữ liệu: `meta`, `nodes`, `ways` |
| `extract_stats.json` | Thống kê deterministic của lần extract |
| `cantho.osm.pbf` | Chỉ tạo khi có `osmium` và dùng `--keep-pbf` |
| `cantho_graph.json` | Đồ thị đường bộ có hướng hoàn chỉnh (`meta`, `nodes`, `edges`) |
| `graph_stats.json` | Thống kê đồ thị, số cạnh theo highway, oneway/construction |
| `graph_validation.json` | Kết quả kiểm tra schema/invariant, WCC/SCC, đảo, cảnh báo |
| `overlay_coverage.json` | Coverage match rule ngập/thi công vào cạnh đồ thị (Pha 2) |
| `benchmark_results.json` | Kết quả benchmark Dijkstra vs A* (M4) |

## Hằng số quan trọng (`src/constants.js`)

- **Bbox chuẩn**: `105.68,9.95,105.84,10.14`; buffer mặc định `0.005°` mỗi phía.
- **Highway whitelist**: `motorway, trunk, primary, secondary, tertiary,
  unclassified, residential, living_street, service, footway, cycleway, path,
  construction`.
- **Profiles**: `motorbike`, `car`, `foot`.
- **Bảng tốc độ nền** (`HIGHWAY_SPEED_KMH`, km/h; `0` = profile không được phép,
  `base_time_s` tương ứng là `null`):

| highway | motorbike | car | foot |
|---|---:|---:|---:|
| motorway | 60 | 80 | 0 |
| trunk | 55 | 70 | 0 |
| primary | 45 | 55 | 4 |
| secondary | 40 | 45 | 4 |
| tertiary | 35 | 40 | 4 |
| unclassified | 30 | 35 | 5 |
| residential | 25 | 25 | 5 |
| living_street | 15 | 15 | 5 |
| service | 15 | 15 | 4 |
| footway | 0 | 0 | 5 |
| cycleway | 0 | 0 | 5 |
| path | 0 | 0 | 4 |
| construction | 10 | 10 | 3 |

- **Ngưỡng ngập cơ bản** (`FLOOD_THRESHOLDS_CM`, cm): motorbike `30`, car `50`,
  foot `10`; hệ số chậm `1 + depthCm / 20` (`FLOOD_SLOWDOWN_DIVISOR_CM = 20`);
  giảm giá tối đa do bóng râm `20%`. Các hằng số này được dùng trong `cost.js`.

## Stage (a) — Extract

```powershell
npm run extract
# hoặc
node src/extract.js --out-dir data/osm
```

Luồng xử lý:

- **Scan bbox**: bbox chuẩn mở rộng `0.005°` mỗi phía
  (`105.675,9.945,105.845,10.145`) để không đứt đường/cầu sát biên.
- Nếu có `osmium` trong PATH (hoặc `OSMIUM_BIN`): chạy
  `osmium extract --bbox <scanBbox> --strategy complete_ways --overwrite` ra
  PBF tạm trong `data/osm/`, rồi parse PBF đó. Không bao giờ cắt vào `data/raw/`.
- Nếu không có `osmium`: streaming 2-pass bằng `osm-pbf-parser`:
  1. **Pass 1**: node trong `scanBbox` → `Map` lookup; way có `highway` thuộc
     whitelist và có ≥ 1 ref trong lookup → nhận way, gom toàn bộ refs vào
     `neededNodeIds`. Giải phóng node lookup trước pass 2.
  2. **Pass 2**: chỉ giữ toạ độ các node thuộc `neededNodeIds`.
  3. Nếu block order của PBF không chuẩn (`way` trước `node`), tự động chuyển
     sang 3-pass với bộ nhớ vẫn giới hạn.
- Cache: nếu `cantho_extract.json` + `extract_stats.json` tồn tại và khớp
  source (đường dẫn, kích thước, mtime), bbox, buffer, schema/extractor version
  thì bỏ qua extract (in `cache hit`). Dùng `node src/extract.js --force` để
  extract lại (npm 10 tự bắt flag `--force` nếu gọi qua `npm run`).

### Options

| Option | Mặc định | Mô tả |
|---|---|---|
| `--source <path>` | `data/raw/vietnam-latest.osm.pbf` | PBF nguồn (chỉ đọc) |
| `--out-dir <path>` | `data/osm` | Thư mục output (không được nằm trong `data/raw/`) |
| `--bbox a,b,c,d` | `105.68,9.95,105.84,10.14` | `minLon,minLat,maxLon,maxLat` |
| `--buffer <deg>` | `0.005` | Buffer mở rộng bbox |
| `--strategy <name>` | `complete_ways` | Strategy osmium: `complete_ways\|smart\|simple` |
| `--osmium` | auto | Bắt buộc dùng osmium, fail nếu không có |
| `--no-osmium` | — | Luôn dùng fallback streaming |
| `--keep-pbf` | tắt | Giữ PBF do osmium cắt tại `data/osm/cantho.osm.pbf` |
| `--force` | tắt | Bỏ qua cache, extract lại |
| `--help`, `-h` | — | In hướng dẫn |

### Schema `cantho_extract.json`

```json
{
  "meta": {
    "schemaVersion": 1,
    "extractorVersion": "extract-v1",
    "sourceFile": "data/raw/vietnam-latest.osm.pbf",
    "sourceSizeBytes": 335938791,
    "sourceMtimeMs": 1797671274315,
    "bbox": { "minLon": 105.68, "minLat": 9.95, "maxLon": 105.84, "maxLat": 10.14 },
    "scanBbox": { "minLon": 105.675, "minLat": 9.945, "maxLon": 105.845, "maxLat": 10.145 },
    "bufferDeg": 0.005,
    "extractMode": "pbf-stream",
    "orderStrategy": "single-scan"
  },
  "nodes": { "88978131": [10.0484405, 105.7838125] },
  "ways": [
    {
      "id": 123456,
      "refs": [88978131, 88978132],
      "tags": { "highway": "residential", "name": "Đường ..." }
    }
  ]
}
```

- `nodes`: object map `nodeId -> [lat, lon]`, chèn theo id số tăng dần.
- `ways`: sort theo `id` tăng dần; `refs` giữ nguyên thứ tự gốc; `tags` chỉ giữ
  các key trong `EXTRACT_TAG_KEYS` theo thứ tự cố định.
- `extract_stats.json`: chứa `meta`, `counters` và `byHighway`; không chứa thời
  gian chạy/RSS để giữ deterministic.

## Stage (b) — Build graph

```powershell
npm run build
# hoặc
node src/build-graph.js --extract data/osm/cantho_extract.json --out-dir data/osm
```

Quy tắc dựng đồ thị:

- **Oneway** chuẩn hoá thành `forward | reverse | both`:
  - `yes/true/1` → chỉ `from → to` (theo chiều way).
  - `-1/reverse` → chỉ `to → from` (ngược chiều way).
  - `no/false/0` → cả hai chiều.
  - `junction=roundabout` không có tag oneway → thuận chiều way.
  - `highway=motorway` không có tag oneway → thuận chiều way; `trunk` mặc định
    hai chiều.
  - Giá trị lạ (vd. `reversible`) → hai chiều thận trọng + đếm
    `ways.unknownOnewayTags`.
- **Construction**: `is_construction = (highway === 'construction')`; tốc độ
  dùng lớp hiệu lực `tags.construction` nếu thuộc whitelist, ngược lại
  `construction`.
- **Haversine** với bán kính Trái Đất `6371008.8 m`; `length_m` làm tròn 3 chữ
  số thập phân. Segment có `length_m <= 0` bị loại.
- Mỗi cạnh có hướng: `base_speed_kmh` và `base_time_s` cho cả 3 profile;
  `base_time_s = length_m / (speedKmh / 3.6)` làm tròn 3 chữ số, `null` nếu
  tốc độ bằng 0.
- Khử **self-loop** (segment nối cùng node) và **cạnh trùng** cùng `(from, to)`:
  giữ cạnh có `length_m` nhỏ nhất; bằng nhau thì theo `way_id` nhỏ hơn rồi `id`.
- Node không được cạnh nào tham chiếu sẽ bị loại khỏi `nodes`.
- Edge được sort theo `(from, to, way_id, id)`.

### Schema `cantho_graph.json`

```json
{
  "meta": {
    "schemaVersion": 1,
    "bbox": { "minLon": 105.68, "minLat": 9.95, "maxLon": 105.84, "maxLat": 10.14 },
    "sourceFile": "data/raw/vietnam-latest.osm.pbf",
    "generatedAt": "2026-12-19T00:00:00.000Z",
    "profiles": {
      "motorbike": { "maxSpeedKmh": 60 },
      "car": { "maxSpeedKmh": 80 },
      "foot": { "maxSpeedKmh": 5 }
    },
    "statsRef": "data/osm/graph_stats.json"
  },
  "nodes": {
    "88978131": { "id": 88978131, "lat": 10.0484405, "lon": 105.7838125 }
  },
  "edges": [
    {
      "id": "e:123456:0:f",
      "way_id": 123456,
      "from": 88978131,
      "to": 88978132,
      "length_m": 12.345,
      "base_speed_kmh": { "motorbike": 25, "car": 25, "foot": 5 },
      "base_time_s": { "motorbike": 1.778, "car": 1.778, "foot": 8.888 },
      "highway": "residential",
      "name": "Đường ...",
      "oneway": false,
      "is_construction": false
    }
  ]
}
```

`graph_stats.json` gồm: `nodes`, `edges`, `onewayEdges`, `bidirectionalEdges`,
`constructionEdges`, `ways` (`totalInExtract`, `accepted`, `withEdges`,
`unknownOnewayTags`), `drops` (self-loop, zero-length, missing ref, duplicate,
unreferenced node, invalid way/highway), `byHighway` (`{ ways, edges }`),
`profiles`, `componentFilter`.

### Options build

| Option | Mặc định | Mô tả |
|---|---|---|
| `--extract <path>` | `data/osm/cantho_extract.json` | Extract JSON đầu vào |
| `--out-dir <path>` | `data/osm` | Thư mục ghi graph + stats |
| `--keep-largest-component` | tắt | Chỉ giữ thành phần liên thông yếu lớn nhất, ghi `meta.componentFilter` |
| `--help`, `-h` | — | In hướng dẫn |

## Stage (c) — Connectivity & Validate

```powershell
npm run validate
# hoặc
node src/validate.js --graph data/osm/cantho_graph.json --out data/osm/graph_validation.json
```

`src/connectivity.js` (thư viện, không đệ quy — dùng DFS/BFS lặp để không tràn
stack với chuỗi dài):

- `findWeakComponents(graph)`: thành phần liên thông yếu (WCC), sort theo kích
  thước giảm dần rồi `minNodeId` tăng dần.
- `findStronglyConnectedComponents(graph)`: SCC bằng Kosaraju lặp.
- `analyzeConnectivity(graph)`: `wccCount`, `sccCount`, kích thước/NodeId lớn
  nhất, top 3 kích thước, `islandCount`, `islandNodeCount`, danh sách đảo mẫu
  (tối đa 20, kèm 5 node id mẫu), cảnh báo khi đồ thị bị phân mảnh.
- `keepLargestComponent(graph)`: trả về bản sao chỉ giữ WCC lớn nhất (tie-break
  theo `minNodeId` nhỏ nhất), không mutate input, kèm `filter` để ghi vào
  `meta.componentFilter`.

`src/validate.js`:

- `validateGraph(graph)`: kiểm tra schema/invariant — meta/bbox/profiles,
  node id/toạ độ hợp lệ, edge id duy nhất, **mọi `from`/`to` phải tồn tại
  trong `nodes`**, không self-loop, không cạnh trùng `(from, to)`, `length_m > 0`,
  `highway` thuộc whitelist, `oneway`/`is_construction` boolean,
  `base_speed_kmh`/`base_time_s` khớp công thức và quy tắc speed=0 → time=null.
- `buildValidationReport(graph)`: gộp kết quả validation + connectivity.
- Ghi `graph_validation.json` với `ok`, `errorCount`, `errors`, `warnings`,
  `summary` (nodes, edges, oneway/construction, WCC/SCC, largest sizes, islands)
  và `connectivity` chi tiết. Nếu có lỗi, CLI vẫn ghi báo cáo và trả exit code 1.

### Options validate

| Option | Mặc định | Mô tả |
|---|---|---|
| `--graph <path>` | `data/osm/cantho_graph.json` | Graph JSON cần kiểm tra |
| `--out <path>` | `data/osm/graph_validation.json` | File báo cáo |
| `--help`, `-h` | — | In hướng dẫn |

## Stage (d) — Routing & Benchmark (M4)

### `src/heap.js`

`MinHeap` — binary min-heap với thứ tự tổng xác định:
`priority` tăng dần → `tie` tăng dần (mặc định node id) → thứ tự chèn. Hỗ trợ
**lazy deletion**: `invalidate(entry)` đánh dấu entry cũ O(1) và heap loại bỏ
khi entry đó lên root lúc `pop()`; ngoài ra có thể truyền `isValid(entry)` cho
heap để kiểm tra stale theo version/giá trị hiện tại. API: `push(priority,
item, tie)`, `pop()`, `peek()`, `invalidate(entry)`, `clear()`, `size`,
`isEmpty()`.

### `src/cost.js`

Chi phí cạnh là **thời gian suy rộng (giây)**:

```text
cost = base_time_s[profile]
       × floodFactor
       × constructionPenalty
       × shadeFactor
```

- `floodDepthCm(depthCm, profile)`: ngập **lớn hơn ngưỡng** (strictly `>`)
  → impassable (`Infinity`); bằng ngưỡng vẫn đi được; ngược lại hệ số
  `1 + depthCm / 20`. Depth âm/không hợp lệ coi như 0.
- `constructionPenalty(edge, penalty = 1.5)`: cạnh `is_construction` nhân
  `DEFAULT_CONSTRUCTION_PENALTY` (mặc định `1.5`), cạnh thường `1`. Có thể
  override theo cạnh bằng `edge.construction_penalty_multiplier` hoặc đánh dấu
  đóng bằng `edge.construction_closed` (→ `Infinity`).
- `shadeScore(valueOrEdge)`: chuẩn hoá điểm bóng râm về `[0, 1]` (đọc từ
  `shade`/`shadeScore`/`shade_score` hoặc số truyền vào); `shadeFactor` =
  `1 - 0.2 × score`, nên giảm giá tối đa `20%` (score 1 → `0.8`).
- `defaultEdgeCost(edge, profileOrOptions, conditions?)`: profile không được
  phép (`base_time_s[profile]` null/≤0) → `Infinity`; hỗ trợ override
  `floodDepthCm`, `shade`, `constructionPenalty`.
- `EdgeCostFn(options)` (alias `createEdgeCostFn`): factory tạo hàm cost dùng
  lại cho một profile/điều kiện cố định, có thể override từng lần gọi:
  `costFn(edge, { floodDepthCm })`.

### `src/routing.js`

- `buildRouter(graph, { profile, costFn?, floodDepthCm?, shade?, constructionPenalty? })`:
  dựng **CSR** theo node id tăng dần; cạnh sort theo
  `(from, to, way_id, edge id)` nên kết quả không phụ thuộc thứ tự input.
  `router.minCostFactor` = `max(length_m / cost)` trên các cạnh đi được
  (mét/đơn vị chi phí). Router có các method `dijkstra`, `astar`,
  `nearestNode`, `nearestNodeWithDistance`, `hasNode`.
- `nearestNode(router, lat, lon)`: quét toàn bộ node bằng Haversine, tie-break
  node id nhỏ nhất; `nearestNodeWithDistance` trả thêm `distanceM`.
- `dijkstra(router, start, goal, options)` / `astar(router, start, goal, options)`:
  kết quả `{ algorithm, found, cost, path, edges, distanceM, expandedNodes,
  pushedNodes, minCostFactor }`; node không tới được → `found: false,
  cost: null`. `options.costFn` cho phép truyền hàm chi phí động.
- **Heuristic A\***: `haversine(u, goal) / minCostFactor` (nhân hệ số an toàn
  `0.999` để tránh vượt bởi làm tròn 3 chữ số của `length_m/base_time_s`),
  admissible theo bất đẳng thức tam giác; tie-break theo priority →
  node id → thứ tự chèn, cập nhật cha chỉ khi chi phí nhỏ hơn thực sự nên
  đường đi xác định.

### `src/benchmark.js`

```powershell
npm run benchmark -- --pairs 60
# hoặc
node src/benchmark.js --graph data/osm/cantho_graph.json --pairs 60
```

- PRNG `mulberry32(seed)`; seed mặc định `20260419`.
- Chọn cặp node có toạ độ hợp lệ, khác nhau, Haversine **≥ 500 m**, không
  trùng cặp có thứ tự; mặc định `--pairs 60`.
- Warmup mặc định `5` lượt mỗi thuật toán (không ghi vào kết quả), sau đó đo
  thời gian từng cặp bằng `performance.now()` và lấy **trung vị ms**.
- Kiểm tra `|costDijkstra - costAStar| <= 1e-6` cho từng cặp (hai thuật toán
  cùng không tới được cũng tính là khớp); sai lệch ghi vào `failures` và CLI
  trả exit code 1.
- `logicHash` (SHA-256) chỉ gồm phần logic xác định (seed, cặp, cost,
  expandedNodes, path node counts, ok/failures); **loại trừ** `generatedAt`,
  các số đo thời gian và tỷ lệ thời gian — chạy lại cùng seed/graph cho cùng
  `logicHash`.
- Output `data/osm/benchmark_results.json` gồm: `meta` phẳng ở root
  (`schemaVersion`, `generatedAt`, `graphFile`, `graphGeneratedAt`, `profile`,
  `seed`, `pairsRequested`, `minDistanceM`, `warmupRuns`, `tolerance`,
  `minCostFactor`, `ok`, `mismatchCount`, `logicHash`, `failures`),
  `summary` (`pairs`, `foundPairs`, `unreachablePairs`, `mismatchCount`,
  `maxAbsCostDiff`, `dijkstraExpandedTotal`, `astarExpandedTotal`,
  `dijkstraExpandedMedian`, `astarExpandedMedian`, `expandedRatio`,
  `dijkstraMedianMs`, `astarMedianMs`, `timeRatio`) và `pairs` chi tiết từng
  cặp (`from`, `to`, `straightLineDistanceM`, `found`, `costDijkstra`,
  `costAStar`, `absCostDiff`, `ok`, `expandedNodesDijkstra`,
  `expandedNodesAStar`, `pathNodesDijkstra`, `pathNodesAStar`, `dijkstraMs`,
  `astarMs`).

| Option | Mặc định | Mô tả |
|---|---|---|
| `--graph <path>` | `data/osm/cantho_graph.json` | Graph JSON đầu vào |
| `--out <path>` | `data/osm/benchmark_results.json` | File kết quả |
| `--pairs <n>` | `60` | Số cặp điểm |
| `--seed <n>` | `20260419` | Seed mulberry32 |
| `--min-distance-m <m>` | `500` | Khoảng cách Haversine tối thiểu |
| `--warmup <n>` | `5` | Số lượt warmup mỗi thuật toán |
| `--profile <name>` | `motorbike` | `motorbike \| car \| foot` |
| `--help`, `-h` | — | In hướng dẫn |

## Pha 2 — Lớp overlay ngập & thi công

> `data/flood/cantho_flood_scenarios.json` và
> `data/construction/cantho_construction_events.json` là **dataset kịch bản
> thực nghiệm** (`is_experimental: true`), không phải dữ liệu đo đạc/dự báo
> chính thức. Không ghi/sửa file trong `data/raw/`.

### Schema `cantho_flood_scenarios.json`

```json
{
  "schemaVersion": 1,
  "is_experimental": true,
  "scenarios": [
    {
      "id": "tide_moderate",
      "name": "Triều cường mức vừa",
      "zones": [
        {
          "id": "moderate-ninh-kieu-riverside",
          "name": "Ninh Kiều ven sông Hậu",
          "bbox": [105.775, 10.02, 105.8, 10.05],
          "depth_cm": 18,
          "source_type": "scenario_experimental_tide_moderate",
          "confidence": 0.65
        }
      ]
    }
  ]
}
```

- Bắt buộc: scenario `id`, `name`, `zones`; mỗi zone `id`, `name`,
  `bbox` (`[minLon, minLat, maxLon, maxLat]`), `depth_cm >= 0`,
  `source_type`, `confidence` trong `[0, 1]`. Thiếu/sai trường → lỗi rõ ràng.
- 3 kịch bản mặc định: `dry_baseline`, `tide_moderate`, `tide_peak_2025`.
- Zone khớp cạnh ưu tiên `edge_ids`/`way_ids` (nếu khai báo); nếu không khớp
  hoặc không khai báo thì fallback `bbox` (đoạn thẳng from→to cắt bbox) /
  `name_match`. Khi nhiều zone chồng lấn, cạnh nhận **depth lớn nhất**.

### Schema `cantho_construction_events.json`

```json
{
  "schemaVersion": 1,
  "is_experimental": true,
  "events": [
    {
      "id": "evt-2025-quang-trung-resurfacing",
      "way_ids": [127236381],
      "mode": "slowdown",
      "penalty_multiplier": 1.8,
      "valid_from": "2025-11-01T00:00:00Z",
      "valid_to": "2026-02-28T23:59:59Z",
      "source_type": "scenario_experimental_construction",
      "note": "Thi công cào bóc mặt đường (mô phỏng)"
    }
  ]
}
```

- Bắt buộc mỗi event: `id`, `mode` (`slowdown` | `closed`),
  `penalty_multiplier >= 1`, `valid_from`, `valid_to` (ISO, `from <= to`),
  `source_type`, `note`; và ít nhất một target: `way_ids`, `edge_ids`, `bbox`,
  hoặc `name` / `name_match`.
- Khớp deterministic: ưu tiên `edge_ids`/`way_ids` trước; nếu không có kết quả
  mới fallback `bbox`/tên đường. Event bổ sung ngoài 410 cạnh
  `highway=construction` có sẵn trong đồ thị.
- `closed` → chi phí `Infinity`; `slowdown` → nhân `penalty_multiplier`.
  Nhiều event active trên cùng cạnh: `closed` thắng, nếu không lấy multiplier
  lớn nhất. Thời gian hiệu lực inclusive; mặc định không truyền `at` sẽ áp
  dụng toàn bộ event (deterministic, không phụ thuộc đồng hồ hệ thống).

### Chạy overlay & coverage

```powershell
npm run overlay
# hoặc
node src/overlays.js --graph data/osm/cantho_graph.json `
  --flood data/flood/cantho_flood_scenarios.json `
  --construction data/construction/cantho_construction_events.json `
  --out data/osm/overlay_coverage.json
```

- Output `data/osm/overlay_coverage.json`: `total_rules`, `matched_rules`,
  `unmatched_rules`; chi tiết `flood.scenarios[]` (`total_rules`,
  `matched_rules`, `matched_edges`, `max_depth_cm`, từng rule
  `match_type`/`matched_edge_count`/`sample_edge_ids`) và `construction`
  (`rules[]`, `matched_edges`), kèm danh sách `unmatched`.
- `src/overlays.js` export: `validateFloodScenarios`,
  `validateConstructionEvents`, `loadOverlayDatasets`, `matchOverlays`,
  `ModifierLayers`, `overlayEdgeCost`, `createOverlayCostFn`,
  `writeOverlayCoverage`, `main`.

### Dùng `ModifierLayers` với cost/routing hiện tại

```js
import { loadOverlayDatasets, matchOverlays, createOverlayCostFn } from './src/overlays.js';
import { defaultEdgeCost } from './src/cost.js';
import { buildRouter } from './src/routing.js';

const datasets = await loadOverlayDatasets();
const { layers, coverage } = matchOverlays(graph, datasets);
const costFn = createOverlayCostFn(layers, {
  scenarioId: 'tide_peak_2025',
  profile: 'motorbike',
  at: '2025-12-20T00:00:00Z', // tùy chọn: lọc event theo valid_from/valid_to
});
const router = buildRouter(graph, { profile: 'motorbike', costFn });
const route = router.dijkstra(start, goal); // A* cho cùng chi phí

// Tương thích trực tiếp với defaultEdgeCost / EdgeCostFn:
const decorated = layers.applyToEdge(edge, {
  scenarioId: 'tide_moderate',
  at: '2025-12-20T00:00:00Z',
});
defaultEdgeCost(decorated, 'motorbike');
```

`layers.applyToEdge()` gắn `flood_depth_cm`, `is_construction`,
`construction_penalty_multiplier` hoặc `construction_closed` lên bản sao cạnh;
`defaultEdgeCost`/`EdgeCostFn` xử lý ngưỡng ngập theo profile (vượt ngưỡng →
`Infinity`), `closed` → `Infinity`, và nhân penalty slowdown.

## Kiểm thử

```powershell
npm test
```

Bộ test dùng `node:test` (không cần framework ngoài), gồm:

- `test/graph.test.js`: Haversine, schema/speed/time, khử self-loop/zero-length/
  missing ref/trùng lặp, construction, validation bắt cạnh treo/trùng/self-loop/
  sai thời gian, tính deterministic.
- `test/oneway.test.js`: bảng chân trị oneway/roundabout/motorway/trunk, hướng
  cạnh cho từng biến thể, chuỗi một chiều A→C nhưng C→A không tới được, và
  A→B / B→A dùng hai tuyến một chiều khác nhau.
- `test/connectivity.test.js`: WCC/SCC, đảo, SCC chuỗi 3000 node (không đệ quy),
  `keepLargestComponent`, tie-break, `--keep-largest-component` trong build và
  báo cáo validation.
- `test/routing.test.js`: heap (priority/tie/seq, lazy deletion, `isValid`),
  cost (ngưỡng ngập strict `>`, hệ số chậm, construction, shade clamp [0,1] và
  giảm tối đa 20%, profile bị cấm), router (CSR deterministic, `nearestNode`
  tie-break, đường một chiều, đường không tới được, chọn tuyến rẻ hơn khi
  construction/flood, A* admissible khớp Dijkstra trên mọi cặp node), benchmark
  (mulberry32, chọn cặp ≥ 500 m, median, parse args, `logicHash` ổn định khi
  đổi `generatedAt`/timing).
- `test/overlays.test.js`: validate schema 2 dataset (thiếu trường bắt buộc),
  load dataset thực nghiệm mặc định, match deterministic (ưu tiên
  edge_id/way_id trước bbox/name, đảo thứ tự cạnh không đổi coverage), đếm
  unmatched, ngập vượt ngưỡng → `Infinity`, construction penalty/slowdown/closed
  + lọc thời gian hợp lệ, tương thích `defaultEdgeCost`/`EdgeCostFn`, và
  `|costDijkstra - costAStar| <= 1e-6` trên đồ thị test có overlay.

## Ghi chú vận hành

- Toàn bộ file Việt Nam (~335 MB, 47 triệu node) được parse streaming với RSS
  dưới vài trăm MB, phù hợp laptop 16 GB.
- `npm run pipeline` hiện chạy `extract && build && validate`.
- M4 đã hoàn thành; chạy `npm run benchmark -- --pairs 60` để sinh
  `data/osm/benchmark_results.json`. Trên một số bản npm/Windows, cờ `--pairs`
  có thể bị npm tiêu thụ khi forward và chỉ còn giá trị `60`; CLI chấp nhận
  thêm tham số vị trí dạng số như `node src/benchmark.js 60`.
