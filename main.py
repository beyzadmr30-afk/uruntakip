import os
from fastapi import FastAPI, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse

from scraper import benzer_urunleri_bul, linkten_veri_cek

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


@app.get("/link-analiz")
def link_analiz(url: str = Query(..., min_length=1)):
    sonuc = linkten_veri_cek(url)
    return JSONResponse(sonuc)


@app.get("/benzer-urunler")
def benzer_urunler(
    ad: str = Query(..., min_length=1),
    min_fiyat: float = Query(0.0),
    max_fiyat: float = Query(100000.0),
):
    oneriler = benzer_urunleri_bul(ad, min_fiyat, max_fiyat)
    return {"oneriler": oneriler}
