# UrbanNav+ Web (`apps/web`)

Frontend bản đồ Pha 4 của UrbanNav+ (thí điểm nội ô Cần Thơ), xây dựng bằng
**Vite + React + MapLibre GL JS**, kết nối trực tiếp với REST API trong
`apps/api`.

Chạy trên **Node.js >= 20.17.0** (đã chọn Vite 6 và MapLibre GL JS 5 tương
thích Node 20.17.0).

## Yêu cầu & cài đặt

```powershell
# Terminal 1 — chạy API trước
cd apps/api
npm install
npm start
# -> http://localhost:3000

# Terminal 2 — cài đặt và chạy web
cd apps/web
npm install
npm run dev
# -> http://localhost:5173
```

## Cấu hình API URL

Mặc định frontend gọi `http://localhost:3000` (API đã bật CORS nên gọi trực
tiếp được). Có thể đổi bằng biến môi trường Vite `VITE_API_BASE_URL`:

```powershell
# Cách 1: tạo file .env.local trong apps/web (không commit)
Copy-Item .env.example .env.local
# Sửa dòng trong .env.local, ví dụ:
# VITE_API_BASE_URL=http://localhost:8080

# Cách 2: đặt biến môi trường cho phiên PowerShell hiện tại
$env:VITE_API_BASE_URL = "http://localhost:8080"
npm run dev
```

Nếu đổi cổng API, chạy API tương ứng:

```powershell
cd apps/api
$env:PORT = 8080
npm start
```

Lưu ý: không chỉnh sửa file `.env` của repo; cấu hình riêng cho web đặt trong
`apps/web/.env.local` (đã được `.gitignore` bỏ qua).

## Scripts

| Lệnh | Mô tả |
|---|---|
| `npm run dev` | Chạy Vite dev server tại `http://localhost:5173` |
| `npm run build` | Build production vào `apps/web/dist` |
| `npm run preview` | Xem thử bản build tại `http://localhost:4173` |
| `npm test` | Chạy test đơn vị Node (`node --test`) cho helper dữ liệu/định dạng |

## Tính năng

- **Bản đồ Cần Thơ**: MapLibre GL JS + nền raster OpenStreetMap, giới hạn
  vùng nhìn trong nội ô Cần Thơ (`lat 9.95–10.14`, `lon 105.68–105.84`).
- **Chọn điểm đi/đến**:
  - Click trực tiếp trên bản đồ sau khi bấm **Chọn trên bản đồ** ở điểm đi
    (A) hoặc điểm đến (B).
  - Nhập tay vĩ độ/kinh độ (hỗ trợ dấu chấm hoặc phẩy thập phân), có kiểm tra
    nằm trong nội ô Cần Thơ.
  - Chọn nhanh từ danh sách địa điểm mẫu (Bến Ninh Kiều, Bình Thủy, Cái Răng,
    Ô Môn, trung tâm Ninh Kiều, bến xe/trung tâm TP).
  - Nút **Đổi chiều hành trình** để hoán đổi điểm đi/đến.
- **Tham số tuyến**:
  - `profile`: `motorbike`, `car`, `foot`.
  - `scenario`: `dry_baseline`, `tide_moderate`, `tide_peak_2025`.
  - `avoidConstruction`: bật/tắt tránh thi công.
  - `shadeWeight`: thanh trượt `0..1` (bước `0.05`) truyền vào lớp cost.
- **Lớp phủ từ `GET /api/overlays`**:
  - Vùng ngập theo kịch bản đang chọn (bbox, tô màu theo độ sâu cm).
  - Sự kiện thi công/rào chắn (`slowdown` màu cam, `closed` màu đỏ).
  - Bật/tắt độc lập từng lớp; click vào vùng phủ để xem popup chi tiết.
- **So sánh tuyến `POST /api/route/compare`**:
  - Vẽ song song tuyến nền (`dry_baseline`, xanh) và tuyến theo kịch bản
    (cam) trên bản đồ, tự động fit vùng nhìn theo tuyến.
  - Hiển thị quãng đường, thời gian, chi phí, số node mở rộng
    (`expandedNodes`), số cạnh, cạnh ngập/độ sâu tối đa, cạnh thi công, snap.
  - Hiển thị độ lệch quãng đường/thời gian/chi phí (`comparison`) và cảnh báo
    từ API (`warnings`), kể cả trường hợp `found: false` / `no_path`.
  - Hiển thị lỗi rõ ràng khi API chưa chạy hoặc trả `400`.

## Cấu trúc thư mục

```text
apps/web/
  package.json
  vite.config.js
  index.html
  .env.example
  README.md
  src/
    main.jsx                    # entrypoint React
    App.jsx                     # layout, state, gọi API, điều khiển bản đồ
    api.js                      # API_BASE_URL + fetch health/overlays/compare
    constants.js                # preset, profile, scenario, bbox nội ô
    format.js                   # định dạng khoảng cách/thời gian/chi phí/delta
    geo.js                      # chuyển overlays/routes sang GeoJSON cho MapLibre
    styles.css                  # giao diện responsive
    components/
      MapView.jsx               # MapLibre: tile OSM, lớp phủ, tuyến, marker, popup
      PointPanel.jsx            # nhập toạ độ / chọn preset / chọn trên bản đồ
      RouteResults.jsx          # thẻ kết quả so sánh + cảnh báo
  test/
    geo.test.js
    format.test.js
```

## Lưu ý khi chạy thử thực tế

- Cần **mạng Internet** để tải tile nền OpenStreetMap
  (`https://tile.openstreetmap.org/{z}/{x}/{y}.png`). Nếu tile bị chặn, nền
  bản đồ có thể trống nhưng lớp phủ, marker và tuyến API vẫn được vẽ.
- Dữ liệu ngập/triều và sự kiện thi công là **kịch bản thực nghiệm
  (synthetic)**, không phải dữ liệu đo đạc/cảnh báo chính thức; xem
  `disclaimer` trả về từ `/api/overlays`.
- Với `tide_peak_2025`, `motorbike`/`foot` có thể trả `found: false` và
  `reason: "no_path"` tùy cặp điểm — UI sẽ hiện cảnh báo thay vì vẽ tuyến.
- API phải chạy trước; nút **Thử lại** trên banner lỗi sẽ tải lại
  `/api/overlays` và `/api/health`.
- Frontend chỉ đọc dữ liệu qua API, không ghi/sửa gì trong `data/raw/`.
