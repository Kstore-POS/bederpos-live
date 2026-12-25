# BederPOS 2027 — POS Desktop API Integration Guide

This guide describes how a Desktop POS application (C# / .NET, Python, Electron, etc.) connects to **BederPOS 2027** via **Supabase PostgREST** (`https://<PROJECT_REF>.supabase.co/rest/v1`).

## Authentication Headers
Use a dedicated POS API key / service role token on the desktop server/POS (never expose service keys in public browser code):
```http
apikey: <SUPABASE_KEY>
Authorization: Bearer <SUPABASE_KEY>
Content-Type: application/json
```

## 1. Pull New Unsynced Pending Orders
```http
GET /rest/v1/orders?place_id=eq.<PLACE_UUID>&status=eq.pending&pos_synced=eq.false&select=*,order_items(*)&order=created_at.asc
```

## 2. Acknowledge Order Sync & Update Status
```http
PATCH /rest/v1/orders?id=eq.<ORDER_UUID>
Prefer: return=representation

{
  "pos_synced": true,
  "pos_synced_at": "2026-12-19T11:00:00Z",
  "status": "confirmed"
}
```
Valid statuses: `pending`, `confirmed`, `ready`, `delivered`, `rejected`.

## 3. Sync Items & Barcodes (Catalog Lookup)
```http
GET /rest/v1/items?place_id=eq.<PLACE_UUID>&barcode=eq.2001000000017&select=*,item_sizes(*),item_addons(*)
```
Update item price or availability from Desktop POS:
```http
PATCH /rest/v1/items?place_id=eq.<PLACE_UUID>&barcode=eq.2001000000017

{
  "price": 125.00,
  "is_available": true
}
```

## 4. Invoice QR Payload Format (`json` / `csv`)
Printed 80mm thermal receipts carry a compact JSON QR payload so a barcode/QR scanner can import an order directly even offline:
```json
{
  "inv": "001",
  "t": "delivery",
  "tbl": "",
  "cust": "أحمد",
  "disc": 10,
  "del": 20,
  "tot": 160,
  "items": [
    { "bc": "2001000000017", "n": "شيش طاووق", "sz": "ربع كيلو", "q": 1, "p": 150 }
  ]
}
```

## 5. Quick Examples

### Python (`requests`)
```python
import requests

BASE = "https://<PROJECT_REF>.supabase.co/rest/v1"
HEADERS = {"apikey": "<KEY>", "Authorization": "Bearer <KEY>", "Content-Type": "application/json"}

orders = requests.get(
    f"{BASE}/orders",
    params={"place_id": "eq.<PLACE_UUID>", "pos_synced": "eq.false", "select": "*,order_items(*)"},
    headers=HEADERS,
).json()
```

### C# (`.NET HttpClient`)
```csharp
var client = new HttpClient();
client.DefaultRequestHeaders.Add("apikey", key);
client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", key);
var json = await client.GetStringAsync(
    $"https://{projectRef}.supabase.co/rest/v1/orders?place_id=eq.{placeId}&pos_synced=eq.false&select=*,order_items(*)"
);
```

### C++ / Qt 5 (`KStorePOS` — `Qt5Network.dll` + `QJsonDocument`)
`KStorePOS` already ships with `Qt5Network.dll`, `libssl-1_1.dll`, `libcrypto-1_1.dll`, and `Qt5WebSockets.dll`. Match incoming lines by `pos_code`, `barcode`, or `(category, item_name, size_name)`.

```cpp
#include <QNetworkAccessManager>
#include <QNetworkRequest>
#include <QNetworkReply>
#include <QJsonDocument>
#include <QJsonArray>
#include <QJsonObject>

void fetchPendingOrders(QNetworkAccessManager* net,
                        const QString& projectRef,
                        const QString& apiKey,
                        const QString& placeId) {
    const QString url = QString(
        "https://%1.supabase.co/rest/v1/orders?place_id=eq.%2&status=eq.pending&pos_synced=eq.false&select=*,order_items(*)"
    ).arg(projectRef, placeId);

    QNetworkRequest req{QUrl(url)};
    req.setRawHeader("apikey", apiKey.toUtf8());
    req.setRawHeader("Authorization", QString("Bearer %1").arg(apiKey).toUtf8());
    req.setRawHeader("Accept", "application/json");

    QNetworkReply* reply = net->get(req);
    QObject::connect(reply, &QNetworkReply::finished, [reply]() {
        if (reply->error() == QNetworkReply::NoError) {
            const QJsonArray orders = QJsonDocument::fromJson(reply->readAll()).array();
            for (const QJsonValue& ov : orders) {
                const QJsonObject o = ov.toObject();
                const QString inv = o["invoice_no"].toString();
                for (const QJsonValue& iv : o["order_items"].toArray()) {
                    const QJsonObject it = iv.toObject();
                    const QString posCode = it["pos_code"].toString();
                    const QString barcode = it["item_barcode"].toString();
                    const QString sizeName = it["size_name"].toString();
                    const double qty = it["quantity"].toDouble();
                    // Map (posCode / barcode / sizeName) directly into KStorePOS ticket line
                    Q_UNUSED(inv); Q_UNUSED(posCode); Q_UNUSED(barcode); Q_UNUSED(sizeName); Q_UNUSED(qty);
                }
            }
        }
        reply->deleteLater();
    });
}
```
