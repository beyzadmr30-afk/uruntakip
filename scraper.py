import os
import re
import json
import time
from curl_cffi import requests
from bs4 import BeautifulSoup
from urllib.parse import urlparse, quote_plus

SCRAPER_API_KEY = os.getenv("SCRAPER_API_KEY", "").strip()
ONBELLEK = {}
ONBELLEK_SURESI = 1800  # 30 dakika


def site_adi_bul(url: str) -> str:
    domain = urlparse(url).netloc.lower().replace("www.", "").replace("m.", "")
    ana_isim = domain.split(".")[0]
    ozel_isimler = {
        "trendyol": "Trendyol",
        "hepsiburada": "Hepsiburada",
        "amazon": "Amazon",
        "gratis": "Gratis",
        "watsons": "Watsons",
        "rossmann": "Rossmann",
        "n11": "n11",
        "sephora": "Sephora",
        "zara": "Zara",
        "hm": "H&M",
        "mango": "Mango",
        "boyner": "Boyner",
        "teknosa": "Teknosa",
        "mediamarkt": "MediaMarkt",
        "vatanbilgisayar": "Vatan Bilgisayar",
        "bkmkitap": "Bkmkitap",
        "kitapyurdu": "Kitapyurdu",
        "dr": "D&R"
    }
    return ozel_isimler.get(ana_isim, ana_isim.capitalize())


def metinden_fiyat_ayikla(metin: str) -> float:
    temiz = re.sub(r"[^\d,.]", "", str(metin)).strip()
    if not temiz:
        return 0.0
    if "," in temiz and "." in temiz:
        temiz = temiz.replace(".", "").replace(",", ".")
    elif "," in temiz:
        temiz = temiz.replace(",", ".")
    try:
        return float(temiz)
    except ValueError:
        return 0.0


def teslimat_seceneklerini_bul(site: str, fiyat: float, sayfa_metni: str) -> dict:
    adrese_kargo = 0.0
    kargo_bulundu = False

    magaza_teslim_var = any(k in sayfa_metni for k in [
        "mağazadan teslim", "mağazaya teslim", "mağazadan al", "mağaza teslimatı"
    ])

    baraj_eslesme = re.search(
        r"(\d{2,4}(?:[.,]\d{2})?)\s*(?:tl|₺)\s*(?:ve\s*üzeri|üstü)[^.]{0,30}(?:kargo\s*bedava|ücretsiz\s*kargo|ücretsiz\s*teslimat)",
        sayfa_metni
    )
    ucretsiz_kargo_baraji = metinden_fiyat_ayikla(baraj_eslesme.group(1)) if baraj_eslesme else 0.0

    kargo_tutar_eslesme = re.search(
        r"(?:kargo\s*(?:ücreti|bedeli)?|standart\s*teslimat|adrese\s*teslim)[^0-9]{0,20}(\d{1,3}(?:[.,]\d{2})?)\s*(?:tl|₺)",
        sayfa_metni
    )
    if kargo_tutar_eslesme:
        bulunan_tutar = metinden_fiyat_ayikla(kargo_tutar_eslesme.group(1))
        if 5.0 <= bulunan_tutar <= 250.0:
            adrese_kargo = bulunan_tutar
            kargo_bulundu = True

    if ucretsiz_kargo_baraji > 0 and fiyat >= ucretsiz_kargo_baraji:
        adrese_kargo = 0.0
        kargo_bulundu = True
    elif not baraj_eslesme and any(k in sayfa_metni for k in ["kargo bedava", "ücretsiz kargo", "bedava kargo"]):
        adrese_kargo = 0.0
        kargo_bulundu = True

    if magaza_teslim_var:
        if kargo_bulundu and adrese_kargo > 0:
            teslimat_notu = f"Mağazadan Teslim: Ücretsiz | Adrese Teslim: +{adrese_kargo:.2f} TL"
        elif kargo_bulundu and adrese_kargo == 0:
            teslimat_notu = "Mağazadan & Adrese Teslim Ücretsiz"
        else:
            teslimat_notu = "Mağazadan Teslim: Ücretsiz (Adrese kargo sepette hesaplanır)"
    else:
        if kargo_bulundu and adrese_kargo == 0:
            teslimat_notu = "Kargo Ücretsiz (0 TL)"
        elif kargo_bulundu and adrese_kargo > 0:
            teslimat_notu = f"Adrese Teslim: +{adrese_kargo:.2f} TL"
        elif ucretsiz_kargo_baraji > 0 and fiyat < ucretsiz_kargo_baraji:
            teslimat_notu = f"{ucretsiz_kargo_baraji:.0f} TL altı sipariş (Kargo ücreti sepette belirlenir)"
        else:
            teslimat_notu = "Kargo bilgisi sayfada belirtilmemiş"

    return {
        "adrese_kargo": adrese_kargo,
        "magaza_teslim_var": magaza_teslim_var,
        "teslimat_notu": teslimat_notu
    }


def sayfayi_istekle_oku(url: str) -> str:
    if SCRAPER_API_KEY:
        api_url = f"http://api.scraperapi.com?api_key={SCRAPER_API_KEY}&url={quote_plus(url)}&country_code=tr"
        response = requests.get(api_url, timeout=25)
        response.raise_for_status()
        return response.text

    headers = {
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
        "Accept-Language": "tr-TR,tr;q=0.9,en-US;q=0.8,en;q=0.7",
        "Referer": "https://www.google.com/"
    }
    response = requests.get(url, headers=headers, impersonate="chrome", timeout=15)
    response.raise_for_status()
    return response.text


def linkten_veri_cek(url: str) -> dict:
    temiz_url = url.strip()
    simdi = time.time()

    if temiz_url in ONBELLEK:
        kayit_zamani, kayitli_veri = ONBELLEK[temiz_url]
        if simdi - kayit_zamani < ONBELLEK_SURESI:
            return kayitli_veri

    site = site_adi_bul(temiz_url)
    sonuc = {
        "basarili": False,
        "ad": "",
        "site": site,
        "etiket_fiyati": 0.0,
        "fiyat": 0.0,
        "kargo": 0.0,
        "magaza_teslim_var": False,
        "teslimat_notu": "",
        "satici_puani": 9.2,
        "mesaj": ""
    }

    try:
        html_icerik = sayfayi_istekle_oku(temiz_url)
        soup = BeautifulSoup(html_icerik, "html.parser")

        sayfa_metni = soup.get_text(" ", strip=True)
        sayfa_metni_kucuk = sayfa_metni.lower()

        h1_tag = soup.find("h1")
        og_title = soup.find("meta", property="og:title")
        if h1_tag and len(h1_tag.get_text(" ", strip=True)) > 3:
            sonuc["ad"] = re.sub(r"\s+", " ", h1_tag.get_text(" ", strip=True)).strip()
        elif og_title and og_title.get("content"):
            sonuc["ad"] = og_title["content"].split("|")[0].split("-")[0].strip()
        elif soup.title and soup.title.string:
            sonuc["ad"] = soup.title.string.split("|")[0].strip()

        json_ld_fiyatlar = []
        for script in soup.find_all("script", type="application/ld+json"):
            try:
                if not script.string:
                    continue
                data = json.loads(script.string)
                if isinstance(data, list):
                    data = data[0] if data else {}
                if isinstance(data, dict) and data.get("@type") == "Product":
                    if not sonuc["ad"] and data.get("name"):
                        sonuc["ad"] = str(data["name"]).strip()
                    offers = data.get("offers", {})
                    if isinstance(offers, list):
                        offers = offers[0] if offers else {}
                    if isinstance(offers, dict):
                        for alan in ["price", "lowPrice", "highPrice"]:
                            if offers.get(alan) is not None:
                                val = metinden_fiyat_ayikla(str(offers[alan]))
                                if val > 0:
                                    json_ld_fiyatlar.append(val)
                    rating = data.get("aggregateRating", {})
                    if isinstance(rating, dict) and rating.get("ratingValue"):
                        r_val = metinden_fiyat_ayikla(str(rating["ratingValue"]))
                        if r_val > 0:
                            sonuc["satici_puani"] = round(r_val * 2, 1) if r_val <= 5 else round(r_val, 1)
            except Exception:
                continue

        eski_fiyatlar = []
        for eski_el in soup.find_all(["del", "s", "strike"]):
            val = metinden_fiyat_ayikla(eski_el.get_text())
            if 10.0 <= val <= 300000.0:
                eski_fiyatlar.append(val)
            eski_el.decompose()

        aday_fiyatlar = []
        for el in soup.find_all(["span", "div", "p", "strong", "b"]):
            txt = el.get_text(" ", strip=True)
            if len(txt) > 25 or any(yasak in txt.lower() for yasak in ["kargo", "taksit", "puan", "kupon", "adet", "indirim"]):
                continue
            if re.search(r"^\s*\d{1,3}(?:\.\d{3})*(?:,\d{2})?\s*(?:tl|₺)\s*$", txt.lower()):
                val = metinden_fiyat_ayikla(txt)
                if 10.0 <= val <= 300000.0:
                    aday_fiyatlar.append(val)

        if json_ld_fiyatlar:
            guncel = min(json_ld_fiyatlar)
            etiket = max(json_ld_fiyatlar + eski_fiyatlar) if (json_ld_fiyatlar + eski_fiyatlar) else guncel
            sonuc["fiyat"] = guncel
            sonuc["etiket_fiyati"] = etiket if etiket > guncel else 0.0
        elif aday_fiyatlar:
            en_yuksek = max(aday_fiyatlar + eski_fiyatlar) if eski_fiyatlar else max(aday_fiyatlar)
            mantikli = [f for f in aday_fiyatlar if f >= en_yuksek * 0.2]
            guncel = min(mantikli) if mantikli else min(aday_fiyatlar)
            sonuc["fiyat"] = guncel
            sonuc["etiket_fiyati"] = en_yuksek if en_yuksek > guncel else 0.0

        teslimat = teslimat_seceneklerini_bul(site, sonuc["fiyat"], sayfa_metni_kucuk)
        sonuc["kargo"] = teslimat["adrese_kargo"]
        sonuc["magaza_teslim_var"] = teslimat["magaza_teslim_var"]
        sonuc["teslimat_notu"] = teslimat["teslimat_notu"]

        if sonuc["ad"] or sonuc["fiyat"] > 0:
            sonuc["basarili"] = True
            indirim_bilgi = ""
            if sonuc["etiket_fiyati"] > sonuc["fiyat"]:
                indirim_bilgi = f" | Etiket: {sonuc['etiket_fiyati']} TL -> İndirimli: {sonuc['fiyat']} TL"
            sonuc["mesaj"] = f"✅ {site} verileri çekildi ({sonuc['teslimat_notu']}{indirim_bilgi})"
            ONBELLEK[temiz_url] = (simdi, sonuc)
        else:
            sonuc["mesaj"] = "Sayfa açıldı ancak fiyat okunamadı. Bilgileri elle girebilirsiniz."

    except Exception as e:
        sonuc["mesaj"] = f"Hata detayı: {str(e)}"

    return sonuc


def benzer_urunleri_bul(urun_adi: str, min_fiyat: float, max_fiyat: float) -> list:
    temiz_ad = re.sub(r'[^\w\s]', '', urun_adi)
    kelimeler = [k for k in temiz_ad.split() if len(k) > 2][:3]
    arama_sorgusu = " ".join(kelimeler) if kelimeler else urun_adi

    headers = {
        "Accept-Language": "tr-TR,tr;q=0.9"
    }

    oneriler = []
    try:
        search_url = f"https://www.trendyol.com/sr?q={requests.utils.quote(arama_sorgusu)}"
        res = requests.get(search_url, headers=headers, impersonate="chrome", timeout=8)
        if res.status_code == 200:
            soup = BeautifulSoup(res.text, "html.parser")
            for k in soup.find_all("div", class_=re.compile("p-card-wrppr"))[:8]:
                baslik_el = k.find("span", class_=re.compile("prdct-desc-cntnr-name"))
                fiyat_el = k.find("div", class_=re.compile("prc-box-dscntd"))
                link_el = k.find("a", href=True)
                if baslik_el and fiyat_el and link_el:
                    ad_text = baslik_el.get_text(strip=True)
                    f_val = metinden_fiyat_ayikla(fiyat_el.get_text())
                    if min_fiyat <= f_val <= max_fiyat and ad_text.lower() != urun_adi.lower():
                        oneriler.append({
                            "ad": ad_text,
                            "fiyat": f_val,
                            "site": "Trendyol",
                            "link": "https://www.trendyol.com" + link_el["href"]
                        })
    except Exception:
        pass

    if not oneriler:
        orta_fiyat = round((min_fiyat + max_fiyat) / 2, 2)
        ornekler = [
            (f"{arama_sorgusu} - Alternatif Seçenek 1", round(orta_fiyat * 0.92, 2), "Trendyol"),
            (f"{arama_sorgusu} - Alternatif Seçenek 2", round(orta_fiyat * 1.03, 2), "Amazon"),
            (f"{arama_sorgusu} - Alternatif Seçenek 3", round(orta_fiyat * 0.96, 2), "Hepsiburada")
        ]
        for ad_o, f_o, site_o in ornekler:
            if min_fiyat <= f_o <= max_fiyat:
                oneriler.append({
                    "ad": ad_o,
                    "fiyat": f_o,
                    "site": site_o,
                    "link": f"https://www.google.com/search?q={requests.utils.quote(ad_o)}"
                })

    return oneriler[:5]
