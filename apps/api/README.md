# UrbanNav+ API (`apps/api`)

REST API cho Pha 3 — Backend API của UrbanNav+ (thí điểm Cần Thơ). Chạy trên
**Node.js >= 20.17.0** (ESM, Express, cors), không cần bước build/transpile.

Khi khởi động, server đọc **một lần** vào RAM và tái sử dụng cho mọi request:

- `data/osm/cantho_graph.json`
- `data/flood/cantho_flood_scenarios.json`
- `data/construction/cantho_construction_events.json`

Server chỉ đọc dữ liệu, **không ghi/sửa bất kỳ file nào trong `data/raw/`**.
Router được dựng sẵn bằng `buildRouter()` từ
`scripts/graph-builder/src/routing.js`; chi phí cạnh dùng
`createOverlayCostFn()` từ `scripts/graph-builder/src/overlays.js`
(ngập theo kịch bản, thi công `slowdown`/`closed`, bóng râm).

## Cài đặt & chạy

```powershell
cd apps/api
npm install
npm start
```

Mặc định server lắng nghe cổng `3000`:

```text
[api] UrbanNav+ API listening on http://localhost:3000 (nodes=83195, edges=169788, scenarios=dry_baseline,tide_moderate,tide_peak_2025, load=... ms)
```

Đổi cổng bằng biến môi trường `PORT`:

```powershell
$env:PORT = 8080
npm start
```

## Kiểm thử

```powershell
cd apps/api
npm test
```

Test dùng Node test runner (`node:test`) trong `test/api.test.js`: health check,
overlays, route hợp lệ trong nội ô Cần Thơ, route né/bị chặn ngập khi bật
`tide_peak_2025`, so sánh tuyến và validate lỗi `400` khi thiếu/sai tham số.

## Endpoints

### `GET /api/health`

Trạng thái server, số node/edge đã nạp và danh sách kịch bản ngập.

```powershell
curl.exe http://localhost:3000/api/health
```

```powershell
Invoke-RestMethod http://localhost:3000/api/health | ConvertTo-Json -Depth 5
```

Ví dụ phản hồi:

```json
{
  "status": "ok",
  "service": "urbannav-api",
  "uptime_s": 12.345,
  "nodeCount": 83195,
  "edgeCount": 169788,
  "arcCount": 169788,
  "scenarios": [
    { "id": "dry_baseline", "name": "Nền khô (dry baseline)", "zoneCount": 2 },
    { "id": "tide_moderate", "name": "Triều cường mức vừa", "zoneCount": 4 },
    { "id": "tide_peak_2025", "name": "Triều cường đỉnh 2025 (mô phỏng)", "zoneCount": 4 }
  ],
  "scenarioIds": ["dry_baseline", "tide_moderate", "tide_peak_2025"],
  "loadedAt": "2026-12-19T00:00:00.000Z"
}
```

### `GET /api/overlays`

Trả về flood scenarios và construction events kèm `bbox`/metadata để Frontend vẽ
lớp phủ. Mỗi zone/event có thêm `matched`, `match_type`, `matched_edge_count`;
event thi công có `matched_bbox` (bbox thực tế của các cạnh khớp) và `bbox`
(bbox khai báo hoặc suy ra từ cạnh khớp).

```powershell
curl.exe http://localhost:3000/api/overlays
```

```powershell
$overlays = Invoke-RestMethod http://localhost:3000/api/overlays
$overlays.flood.scenarios | Select-Object id, name, bbox, matched_edges, max_depth_cm
$overlays.construction.events | Select-Object id, mode, penalty_multiplier, bbox, matched_edge_count
```

### `POST /api/route`

Body JSON:

| Trường | Kiểu | Bắt buộc | Mô tả |
|---|---|---|---|
| `from` | `[lat, lon]` | có | Điểm đi (WGS84), tự snap vào `nearestNode` |
| `to` | `[lat, lon]` | có | Điểm đến (WGS84), tự snap vào `nearestNode` |
| `profile` | `'motorbike' \| 'car' \| 'foot'` | có | Hồ sơ phương tiện |
| `scenario` | `'dry_baseline' \| 'tide_moderate' \| 'tide_peak_2025'` | có | Kịch bản ngập |
| `avoidConstruction` | `boolean` | không (mặc định `false`) | `true`: áp dụng rào chắn/thi công (`slowdown` nhân phạt, `closed` cấm); `false`: bỏ qua sự kiện thi công bổ sung |
| `shadeWeight` | `number` trong `[0, 1]` | không | Trọng số bóng râm truyền vào lớp cost (giảm tối đa 20%) |

Server snap `from`/`to` vào node gần nhất, chạy **A\*** với `createOverlayCostFn`
và trả về:

- `geometry`: GeoJSON `LineString` (toạ độ `[lon, lat]`), kèm `geojson` Feature.
- `distance_m`, `time_s`, `cost`, `expandedNodes` (cùng `floodedEdges`,
  `constructionEdges`, `maxFloodDepthCm`, `snap`).
- `warnings`: danh sách cảnh báo (số cạnh ngập/thi công đi qua, snap xa, hoặc lý
  do không tìm thấy đường). Khi không tìm thấy đường: HTTP `200` với
  `found: false`, `geometry: null`, `reason: "no_path"` và `warnings`.
- Lỗi tham số: HTTP `400` kèm `{ "error": "...", "details": [...] }`.

Ví dụ `curl.exe` (Windows):

```powershell
curl.exe -X POST http://localhost:3000/api/route `
  -H "Content-Type: application/json" `
  -d "{\"from\":[10.02,105.745],\"to\":[10.09,105.745],\"profile\":\"motorbike\",\"scenario\":\"dry_baseline\",\"avoidConstruction\":false}"
```

Ví dụ PowerShell `Invoke-RestMethod`:

```powershell
$body = @{
  from              = @(10.02, 105.745)
  to                = @(10.09, 105.745)
  profile           = "motorbike"
  scenario          = "tide_peak_2025"
  avoidConstruction = $true
  shadeWeight       = 0.5
} | ConvertTo-Json

$route = Invoke-RestMethod -Method Post `
  -Uri http://localhost:3000/api/route `
  -ContentType "application/json" `
  -Body $body

$route | Select-Object found, distance_m, time_s, cost, expandedNodes, floodedEdges
$route.warnings
$route.geometry
```

> Lưu ý: `avoidConstruction = $true` khiến tuyến né các sự kiện thi công
> (`closed` bị cấm, `slowdown` bị nhân phạt). Với `tide_peak_2025` và
> `motorbike`, các vùng ngập sâu > 30 cm là không thể đi qua nên tuyến sẽ né
> vùng ngập hoặc trả `found: false` nếu không còn đường.

### `POST /api/route/compare`

Nhận cùng body với `/api/route`, trả về song song:

- `baseline`: tuyến theo kịch bản `dry_baseline`.
- `scenario`: tuyến theo `scenario` đã chọn (cùng `profile`,
  `avoidConstruction`, `shadeWeight`).
- `comparison`: chênh lệch `distanceDeltaM`, `timeDeltaS`, `costDelta` và
  `bothFound`.

```powershell
$body = @{
  from              = @(10.02, 105.745)
  to                = @(10.09, 105.745)
  profile           = "motorbike"
  scenario          = "tide_moderate"
  avoidConstruction = $true
} | ConvertTo-Json

$cmp = Invoke-RestMethod -Method Post `
  -Uri http://localhost:3000/api/route/compare `
  -ContentType "application/json" `
  -Body $body

$cmp.baseline | Select-Object found, distance_m, time_s, cost
$cmp.scenario | Select-Object found, distance_m, time_s, cost
$cmp.comparison
```

Ví dụ `curl.exe`:

```powershell
curl.exe -X POST http://localhost:3000/api/route/compare `
  -H "Content-Type: application/json" `
  -d "{\"from\":[10.02,105.745],\"to\":[10.09,105.745],\"profile\":\"motorbike\",\"scenario\":\"tide_moderate\",\"avoidConstruction\":true}"
```

## Cấu trúc thư mục

```text
apps/api/
  package.json
  README.md
  src/
    server.js          # entrypoint: nạp runtime một lần rồi listen
    runtime.js         # đọc JSON, validate, match overlays, buildRouter
    app.js             # Express app, CORS, JSON, routes, xử lý lỗi
    routingService.js  # validate input, snap, A*, warnings, compare
  test/
    api.test.js        # node:test
```
