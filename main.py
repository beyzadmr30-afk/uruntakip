import os
import re
from urllib.parse import quote_plus, urlparse
from typing import Optional

import httpx
from bs4 import BeautifulSoup
from fastapi import FastAPI, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.path.join(BASE_DIR, "database.db")

app = FastAPI(title="Akıllı Fiyat & Fırsat Dedektörü API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/")
def serve_index():
    return FileResponse(os.path.join(BASE_DIR, "index.html"), media_type="text/html")


@app.get("/app.js")
def serve_app_js():
    return FileResponse(os.path.join(BASE_DIR, "app.js"), media_type="application/javascript")


@app.get("/style.css")
def serve_style_css():
    return FileResponse(os.path.join(BASE_DIR, "style.css"), media_type="text/css")


def _fiyat_temizle(metin: str) -> Optional[float]:
    if not metin:
        return None
    temiz = re.sub(r"[^\d,.]", "", metin).strip()
    if not temiz:
        return None
    if "," in temiz and "." in temiz:
        temiz = temiz.replace(".", "").replace(",", ".")
    elif "," in temiz:
        parcalar = temiz.split(",")
        if len(parcalar[-1]) == 2:
            temiz = "".join(parcalar[:-1]).replace(".", "") + "." + parcalar[-1]
        else:
            temiz = temiz.replace(",", "")
    else:
        parcalar = temiz.split(".")
        if len(parcalar) > 1 and len(parcalar[-1]) == 3:
            temiz = "".join(parcalar)
    try:
        deger = float(temiz)
        return deger if deger > 0 else None
    except ValueError:
        return None


def _site_adi_bul(url: str) -> str:
    try:
        host = urlparse(url).hostname or ""
        host = re.sub(r"^(www\.|m\.)", "", host, flags=re.I)
        ana = host.split(".")[0].lower()
        harita = {
            "trendyol": "Trendyol",
            "hepsiburada": "Hepsiburada",
            "n11": "N11",
            "amazon": "Amazon",
            "bkmkitap": "Bkmkitap",
            "gratis": "Gratis",
            "watsons": "Watsons",
            "boyner": "Boyner",
            "lcwaikiki": "LC Waikiki",
            "defacto": "DeFacto",
            "koton": "Koton",
            "mavi": "Mavi",
            "teknosa": "Teknosa",
            "vatanbilgisayar": "Vatan Bilgisayar",
            "mediamarkt": "MediaMarkt",
            "kitapyurdu": "Kitapyurdu",
            "dr": "D&R",
            "sephora": "Sephora",
            "ikea": "IKEA",
        }
        return harita.get(ana, ana.capitalize() if ana else "Mağaza")
    except Exception:
        return "Mağaza"


@app.get("/link-analiz")
async def link_analiz(url: str = Query(..., min_length=1)):
    site = _site_adi_bul(url)
    baslik = ""
    fiyat = 0.0
    etiket_fiyati = 0.0
    kargo = 0.0
    satici_puani = 9.0
    basarili = False
    mesaj = "Bağlantı incelendi."

    headers = {
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) "
            "Chrome/124.0.0.0 Safari/537.36"
        ),
        "Accept-Language": "tr-TR,tr;q=0.9,en-US;q=0.8,en;q=0.7",
    }

    try:
        async with httpx.AsyncClient(follow_redirects=True, timeout=12.0) as client:
            resp = await client.get(url, headers=headers)
            if resp.status_code == 200 and resp.text:
                soup = BeautifulSoup(resp.text, "html.parser")

                og_title = soup.find("meta", property="og:title")
                if og_title and og_title.get("content"):
                    baslik = og_title["content"].strip()
                elif soup.title and soup.title.string:
                    baslik = soup.title.string.strip()

                for prop in ("product:price:amount", "og:price:amount"):
                    meta_f = soup.find("meta", property=prop)
                    if meta_f and meta_f.get("content"):
                        bulunan = _fiyat_temizle(meta_f["content"])
                        if bulunan:
                            fiyat = bulunan
                            break

                if fiyat == 0.0:
                    eslesmeler = re.findall(r"(\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{2})?)\s*(?:TL|₺)", resp.text)
                    adaylar = [_fiyat_temizle(x) for x in eslesmeler]
                    adaylar = [x for x in adaylar if x and x >= 1.0]
                    if adaylar:
                        fiyat = adaylar[0]

                if baslik or fiyat > 0:
                    basarili = True
                    mesaj = "✅ Ürün bilgileri çekildi, ekleyebilirsin!"
                else:
                    mesaj = "ℹ️ Sayfa açıldı; eksik alanları doldurup ekleyebilirsin."
            else:
                mesaj = "ℹ️ Site doğrudan veri vermedi; linkten bilgi çıkarıldı."
    except Exception:
        mesaj = "ℹ️ Bağlantı zaman aşımına uğradı veya engellendi; bilgileri kontrol edip ekleyebilirsin."

    return JSONResponse({
        "basarili": basarili,
        "mesaj": mesaj,
        "ad": baslik,
        "site": site,
        "fiyat": fiyat,
        "etiket_fiyati": etiket_fiyati,
        "kargo": kargo,
        "satici_puani": satici_puani,
        "magaza_teslim_var": False,
    })


@app.get("/benzer-urunler")
async def benzer_urunler(
    ad: str = Query(..., min_length=1),
    min_fiyat: float = Query(0.0),
    max_fiyat: float = Query(100000.0),
):
    kisa_ad = " ".join(ad.split()[:4]).strip() or ad.strip()
    enc = quote_plus(kisa_ad)
    oneriler = [
        {
            "ad": f"{kisa_ad} - Trendyol Arama Sonucu",
            "site": "Trendyol",
            "fiyat": round(max(min_fiyat, min(max_fiyat, (min_fiyat + max_fiyat) / 2 if max_fiyat > min_fiyat else 500.0)), 2),
            "link": f"https://www.trendyol.com/sr?q={enc}",
        },
        {
            "ad": f"{kisa_ad} - Hepsiburada Arama Sonucu",
            "site": "Hepsiburada",
            "fiyat": round(max(min_fiyat, min(max_fiyat, max_fiyat if max_fiyat > 0 else 650.0)), 2),
            "link": f"https://www.hepsiburada.com/ara?q={enc}",
        },
        {
            "ad": f"{kisa_ad} - N11 Arama Sonucu",
            "site": "N11",
            "fiyat": round(max(min_fiyat, min(max_fiyat, min_fiyat if min_fiyat > 0 else 450.0)), 2),
            "link": f"https://www.n11.com/arama?q={enc}",
        },
    ]
    return {"oneriler": oneriler}
