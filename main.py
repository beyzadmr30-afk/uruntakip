import os
import sqlite3
from datetime import datetime, timedelta
from apscheduler.schedulers.background import BackgroundScheduler
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel
from scraper import benzer_urunleri_bul, linkten_veri_cek

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.path.join(BASE_DIR, "database.db")

app = FastAPI(title="Akıllı Fiyat & Fırsat Dedektörü API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


def get_db_connection():
    return sqlite3.connect(DB_PATH)


def init_db():
    conn = get_db_connection()
    c = conn.cursor()
    c.execute('''CREATE TABLE IF NOT EXISTS urunler_v3 (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    ad TEXT,
                    link TEXT,
                    site TEXT,
                    etiket_fiyati REAL DEFAULT 0,
                    fiyat REAL,
                    kargo REAL,
                    teslimat_notu TEXT DEFAULT '',
                    satici_puani REAL,
                    min_hedef REAL DEFAULT 0,
                    max_hedef REAL DEFAULT 0,
                    son_kontrol TEXT
                )''')
    c.execute('''CREATE TABLE IF NOT EXISTS fiyat_gecmisi_v3 (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    urun_id INTEGER,
                    net_maliyet REAL,
                    tarih TEXT
                )''')
    conn.commit()
    conn.close()


init_db()


def otomatik_fiyatlari_guncelle():
    conn = get_db_connection()
    c = conn.cursor()
    c.execute("SELECT id, link, fiyat, kargo FROM urunler_v3")
    urunler = c.fetchall()
    simdi_str = datetime.now().strftime("%d.%m %H:%M")

    for u_id, link, eski_fiyat, eski_kargo in urunler:
        if not link or not link.startswith("http"):
            continue
        veri = linkten_veri_cek(link)
        yeni_fiyat = veri.get("fiyat", 0.0)
        yeni_etiket = veri.get("etiket_fiyati", veri.get("ilk_fiyat", yeni_fiyat))
        yeni_kargo = veri.get("kargo", eski_kargo)

        if veri.get("basarili") and yeni_fiyat > 0:
            yeni_net = yeni_fiyat + yeni_kargo
            c.execute('''UPDATE urunler_v3
                         SET etiket_fiyati = ?, fiyat = ?, kargo = ?, son_kontrol = ?
                         WHERE id = ?''', (yeni_etiket, yeni_fiyat, yeni_kargo, simdi_str, u_id))
            c.execute("INSERT INTO fiyat_gecmisi_v3 (urun_id, net_maliyet, tarih) VALUES (?, ?, ?)",
                      (u_id, yeni_net, simdi_str))
        else:
            c.execute("UPDATE urunler_v3 SET son_kontrol = ? WHERE id = ?", (simdi_str, u_id))

    conn.commit()
    conn.close()


scheduler = BackgroundScheduler()
scheduler.add_job(otomatik_fiyatlari_guncelle, "interval", minutes=30)
scheduler.start()


class UrunEkle(BaseModel):
    ad: str
    link: str
    site: str
    etiket_fiyati: float = 0.0
    fiyat: float
    ilk_fiyat: float = 0.0
    kargo: float = 0.0
    teslimat_notu: str = ""
    satici_puani: float = 9.0


class AralikGuncelle(BaseModel):
    min_hedef: float
    max_hedef: float


class HizliGuncelle(BaseModel):
    fiyat: float
    teslimat_notu: str = ""


def karar_motoru_hesapla(guncel_maliyet: float, gecmis_fiyatlar: list, min_h: float, max_h: float):
    if max_h > 0 and min_h <= guncel_maliyet <= max_h:
        return "🎯 Hedef Aralığında!", f"İstediğiniz {min_h:.0f} - {max_h:.0f} TL aralığında. Hemen alınabilir!"
    if not gecmis_fiyatlar:
        return "🟡 Takibe Alındı", "Sistem fiyatları otomatik takip ediyor."

    min_fiyat = min(gecmis_fiyatlar)
    ort_fiyat = sum(gecmis_fiyatlar) / len(gecmis_fiyatlar)

    if guncel_maliyet <= min_fiyat * 1.02:
        return "🟢 Gerçek Fırsat", f"Son dönemin dip fiyatında (Ort: {ort_fiyat:.2f} TL)."
    elif guncel_maliyet >= ort_fiyat * 1.05:
        return "🔴 Şişirilmiş Fiyat", f"Ortalamanın ({ort_fiyat:.2f} TL) üzerinde. Bekleyin."
    else:
        return "🟡 Normal Fiyat", f"Piyasa ortalaması ({ort_fiyat:.2f} TL) bandında."


def guven_fiyat_skoru(net_maliyet: float, ort_fiyat: float, satici_puani: float):
    fiyat_orani = min(ort_fiyat / net_maliyet, 1.2) if net_maliyet > 0 else 1.0
    fiyat_skoru = (fiyat_orani / 1.2) * 60
    satici_skoru = (satici_puani / 10.0) * 40
    return round(fiyat_skoru + satici_skoru, 1)


@app.get("/")
def ana_sayfa():
    return FileResponse(os.path.join(BASE_DIR, "index.html"))


@app.get("/style.css")
def stil_dosyasi():
    return FileResponse(os.path.join(BASE_DIR, "style.css"))


@app.get("/link-analiz")
def link_analiz(url: str):
    return linkten_veri_cek(url)


@app.post("/urun-ekle")
def urun_ekle(urun: UrunEkle):
    gelen_etiket = urun.ilk_fiyat if urun.ilk_fiyat > 0 else urun.etiket_fiyati
    etiket = gelen_etiket if gelen_etiket > urun.fiyat else urun.fiyat
    net_maliyet = urun.fiyat + urun.kargo
    varsayilan_min = round(net_maliyet * 0.80, 0)
    varsayilan_max = round(net_maliyet * 1.10, 0)
    simdi_str = datetime.now().strftime("%d.%m %H:%M")

    conn = get_db_connection()
    c = conn.cursor()
    c.execute('''INSERT INTO urunler_v3
                 (ad, link, site, etiket_fiyati, fiyat, kargo, teslimat_notu, satici_puani, min_hedef, max_hedef, son_kontrol)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
              (urun.ad, urun.link, urun.site, etiket, urun.fiyat, urun.kargo, urun.teslimat_notu, urun.satici_puani, varsayilan_min, varsayilan_max, simdi_str))
    urun_id = c.lastrowid

    simdi = datetime.now()
    carpanlar = [1.08, 1.05, 1.12, 1.03, 1.00]
    for i, carpan in enumerate(carpanlar):
        gun = (simdi - timedelta(days=(4 - i))).strftime("%d.%m %H:%M")
        gecmis_fiyat = round(net_maliyet * carpan, 2)
        c.execute("INSERT INTO fiyat_gecmisi_v3 (urun_id, net_maliyet, tarih) VALUES (?, ?, ?)",
                  (urun_id, gecmis_fiyat, gun))

    conn.commit()
    conn.close()
    return {"mesaj": "Ürün eklendi", "urun_id": urun_id}


@app.put("/urun-aralik/{urun_id}")
def urun_aralik_guncelle(urun_id: int, aralik: AralikGuncelle):
    conn = get_db_connection()
    c = conn.cursor()
    c.execute("UPDATE urunler_v3 SET min_hedef = ?, max_hedef = ? WHERE id = ?",
              (aralik.min_hedef, aralik.max_hedef, urun_id))
    conn.commit()
    conn.close()
    return {"mesaj": "Fiyat aralığı güncellendi"}


@app.put("/urun-hizli-guncelle/{urun_id}")
def urun_hizli_guncelle(urun_id: int, veri: HizliGuncelle):
    conn = get_db_connection()
    c = conn.cursor()
    c.execute("SELECT kargo FROM urunler_v3 WHERE id = ?", (urun_id,))
    row = c.fetchone()
    if row:
        kargo = row[0]
        simdi_str = datetime.now().strftime("%d.%m %H:%M")
        c.execute("UPDATE urunler_v3 SET fiyat = ?, teslimat_notu = ?, son_kontrol = ? WHERE id = ?",
                  (veri.fiyat, veri.teslimat_notu, simdi_str, urun_id))
        c.execute("INSERT INTO fiyat_gecmisi_v3 (urun_id, net_maliyet, tarih) VALUES (?, ?, ?)",
                  (urun_id, veri.fiyat + kargo, simdi_str))
    conn.commit()
    conn.close()
    return {"mesaj": "Ürün fiyatı ve notu güncellendi"}


@app.delete("/urun-sil/{urun_id}")
def urun_sil(urun_id: int):
    conn = get_db_connection()
    c = conn.cursor()
    c.execute("DELETE FROM fiyat_gecmisi_v3 WHERE urun_id = ?", (urun_id,))
    c.execute("DELETE FROM urunler_v3 WHERE id = ?", (urun_id,))
    conn.commit()
    conn.close()
    return {"mesaj": "Ürün silindi"}


@app.get("/benzer-urunler")
def benzer_urunler(ad: str, min_fiyat: float, max_fiyat: float):
    return {"oneriler": benzer_urunleri_bul(ad, min_fiyat, max_fiyat)}


@app.get("/urunler")
def urunleri_getir():
    conn = get_db_connection()
    c = conn.cursor()
    c.execute("SELECT id, ad, link, site, etiket_fiyati, fiyat, kargo, teslimat_notu, satici_puani, min_hedef, max_hedef, son_kontrol FROM urunler_v3")
    satirlar = c.fetchall()

    sonuc = []
    toplam_sepet_maliyeti = 0.0

    for s in satirlar:
        u_id, ad, link, site, etiket_fiyati, fiyat, kargo, teslimat_notu, puan, min_h, max_h, son_kontrol = s
        net_maliyet = fiyat + kargo
        toplam_sepet_maliyeti += net_maliyet

        c.execute("SELECT net_maliyet, tarih FROM fiyat_gecmisi_v3 WHERE urun_id = ?", (u_id,))
        gecmis = c.fetchall()
        fiyat_listesi = [g[0] for g in gecmis]
        ort = sum(fiyat_listesi) / len(fiyat_listesi) if fiyat_listesi else net_maliyet

        rozet, aciklama = karar_motoru_hesapla(net_maliyet, fiyat_listesi, min_h, max_h)
        skor = guven_fiyat_skoru(net_maliyet, ort, puan)

        sonuc.append({
            "id": u_id,
            "ad": ad,
            "link": link,
            "site": site,
            "etiket_fiyati": etiket_fiyati,
            "ilk_fiyat": etiket_fiyati,
            "fiyat": fiyat,
            "net_maliyet": net_maliyet,
            "kargo": kargo,
            "teslimat_notu": teslimat_notu or "",
            "satici_puani": puan,
            "min_hedef": min_h,
            "max_hedef": max_h,
            "son_kontrol": son_kontrol or "Az önce",
            "karar_rozeti": rozet,
            "karar_aciklama": aciklama,
            "fiyat_guven_skoru": skor,
            "gecmis": [{"tarih": g[1], "fiyat": g[0]} for g in gecmis]
        })

    conn.close()
    return {
        "urunler": sonuc,
        "toplam_sepet_maliyeti": round(toplam_sepet_maliyeti, 2)
    }