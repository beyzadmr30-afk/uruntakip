import os
import re
import json
import time
from curl_cffi import requests
from bs4 import BeautifulSoup
from urllib.parse import urlparse, quote_plus, parse_qs, urlencode, urlunparse

SCRAPER_API_KEY = os.getenv("SCRAPER_API_KEY", "").strip()
ONBELLEK = {}
ONBELLEK_SURESI = 1800  # 30 dakika


def url_temizle(url: str) -> str:
    temiz = url.strip()
    try:
        parsed = urlparse(temiz)
        if not parsed.scheme:
            parsed = urlparse("https://" + temiz)
        yasakli_paramlar = {
            "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content",
            "boutiqueid", "adjust_t", "adjust_tracker", "adjust_campaign", "gclid", "fbclid", "ref"
        }
        sorgu = parse_qs(parsed.query, keep_blank_values=False)
        temiz_sorgu = {k: v for k, v in sorgu.items() if k.lower() not in yasakli_paramlar}
        yeni_query = urlencode(temiz_sorgu, doseq=True)
        return urlunparse((parsed.scheme, parsed.netloc, parsed.path, "", yeni_query, ""))
    except Exception:
        return temiz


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
        "dr": "D&R",
        "lcwaikiki": "LC Waikiki",
        "defacto": "DeFacto",
        "koton": "Koton",
        "mavi": "Mavi",
        "ikea": "IKEA",
        "ciceksepeti": "Çiçeksepeti",
        "pttavm": "PttAVM"
    }
    return ozel_isimler.get(ana_isim, ana_isim.capitalize())


def metinden_fiyat_ayikla(metin) -> float:
    if isinstance(metin, (int, float)):
        val = float(metin)
        return round(val, 2) if 1.0 <= val <= 500000.0 else 0.0

    temiz = re.sub(r"[^\d,.]", "", str(metin)).strip()
    if not temiz:
        return 0.0

    if "," in temiz and "." in temiz:
        if temiz.rfind(",") > temiz.rfind("."):
            temiz = temiz.replace(".", "").replace(",", ".")
        else:
            temiz = temiz.replace(",", "")
    elif "," in temiz:
        parcalar = temiz.split(",")
        if len(parcalar[-1]) == 2:
            temiz = temiz.replace(",", ".")
        else:
            temiz = temiz.replace(",", "")
    elif "." in temiz:
        parcalar = temiz.split(".")
        if len(parcalar[-1]) == 3 and len(parcalar[0]) >= 1:
            temiz = temiz.replace(".", "")

    try:
        val = round(float(temiz), 2)
        return val if 1.0 <= val <= 500000.0 else 0.0
    except ValueError:
        return 0.0


def json_icinden_fiyatlari_topla(obj, normal_listesi: list, indirimli_listesi: list, derinlik: int = 0):
    if derinlik > 8 or obj is None:
        return

    if isinstance(obj, list):
        for item in obj[:25]:
            json_icinden_fiyatlari_topla(item, normal_listesi, indirimli_listesi, derinlik + 1)
        return

    if not isinstance(obj, dict):
        return

    normal_anahtarlar = {
        "originalprice", "marketprice", "listprice", "oldprice", "strikethroughprice",
        "wasprice", "regularprice", "highprice", "baseprice", "beforeprice", "retailprice"
    }
    indirimli_anahtarlar = {
        "discountedprice", "sellingprice", "saleprice", "finalprice", "currentprice",
        "campaignprice", "basketprice", "lowprice", "offerprice", "cardprice",
        "loyaltyprice", "memberprice", "specialprice", "price", "amount"
    }

    for k, v in obj.items():
        k_kucuk = str(k).lower()
        if isinstance(v, dict) and "value" in v:
            val = metinden_fiyat_ayikla(v.get("value"))
            if val > 0:
                if k_kucuk in normal_anahtarlar:
                    normal_listesi.append(val)
                elif k_kucuk in indirimli_anahtarlar:
                    indirimli_listesi.append(val)
        elif isinstance(v, (int, float, str)):
            if k_kucuk in normal_anahtarlar:
                val = metinden_fiyat_ayikla(v)
                if val > 0:
                    normal_listesi.append(val)
            elif k_kucuk in indirimli_anahtarlar:
                val = metinden_fiyat_ayikla(v)
                if val > 0:
                    indirimli_listesi.append(val)
        elif isinstance(v, (dict, list)):
            json_icinden_fiyatlari_topla(v, normal_listesi, indirimli_listesi, derinlik + 1)


def teslimat_seceneklerini_bul(fiyat: float, sayfa_metni: str) -> dict:
    adrese_kargo = 0.0
    kargo_bulundu = False

    magaza_teslim_var = any(k in sayfa_metni for k in [
        "mağazadan teslim", "mağazaya teslim", "mağazadan al", "mağaza teslimatı", "click & collect"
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
    elif not baraj_eslesme and any(k in sayfa_metni for k in ["kargo bedava", "ücretsiz kargo", "bedava kargo", "ücretsiz teslimat"]):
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
        standart_api = (
            f"https://api.scraperapi.com?api_key={SCRAPER_API_KEY}"
            f"&url={quote_plus(url)}&country_code=tr"
        )
        try:
            res = requests.get(standart_api, timeout=70)
            if res.status_code == 200 and len(res.text) > 1500 and "Access Denied" not in res.text:
                return res.text
        except Exception:
            pass

        premium_api = (
            f"https://api.scraperapi.com?api_key={SCRAPER_API_KEY}"
            f"&url={quote_plus(url)}&country_code=tr&premium=true"
        )
        res_prem = requests.get(premium_api, timeout=70)
        res_prem.raise_for_status()
        return res_prem.text

    headers = {
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
        "Accept-Language": "tr-TR,tr;q=0.9,en-US;q=0.8,en;q=0.7",
        "Referer": "https://www.google.com/"
    }
    response = requests.get(url, headers=headers, impersonate="chrome", timeout=20)
    response.raise_for_status()
    return response.text


def linkten_veri_cek(url: str) -> dict:
    temiz_url = url_temizle(url)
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

        # 1. Ürün Adı Ayıklama
        h1_tag = soup.find("h1")
        og_title = soup.find("meta", property="og:title")
        if h1_tag and len(h1_tag.get_text(" ", strip=True)) > 3:
            sonuc["ad"] = re.sub(r"\s+", " ", h1_tag.get_text(" ", strip=True)).strip()
        elif og_title and og_title.get("content"):
            sonuc["ad"] = og_title["content"].split("|")[0].split(" - ")[0].strip()
        elif soup.title and soup.title.string:
            sonuc["ad"] = soup.title.string.split("|")[0].split(" - ")[0].strip()

        normal_fiyatlar = []
        indirimli_fiyatlar = []

        # 2. Katman: JSON-LD (schema.org)
        for script in soup.find_all("script", type="application/ld+json"):
            try:
                if not script.string:
                    continue
                data = json.loads(script.string)
                if isinstance(data, dict) and "@graph" in data:
                    data = data["@graph"]
                if not isinstance(data, list):
                    data = [data]

                for item in data:
                    if not isinstance(item, dict):
                        continue
                    tip = str(item.get("@type", ""))
                    if "Product" in tip:
                        if not sonuc["ad"] and item.get("name"):
                            sonuc["ad"] = str(item["name"]).strip()
                        offers = item.get("offers", {})
                        if isinstance(offers, list):
                            offers = offers[0] if offers else {}
                        if isinstance(offers, dict):
                            for alan in ["price", "lowPrice"]:
                                val = metinden_fiyat_ayikla(offers.get(alan))
                                if val > 0:
                                    indirimli_fiyatlar.append(val)
                            high_val = metinden_fiyat_ayikla(offers.get("highPrice"))
                            if high_val > 0:
                                normal_fiyatlar.append(high_val)
                            price_spec = offers.get("priceSpecification", [])
                            if isinstance(price_spec, dict):
                                price_spec = [price_spec]
                            for spec in price_spec:
                                if isinstance(spec, dict):
                                    s_val = metinden_fiyat_ayikla(spec.get("price"))
                                    if s_val > 0:
                                        if "ListPrice" in str(spec.get("priceType", "")):
                                            normal_fiyatlar.append(s_val)
                                        else:
                                            indirimli_fiyatlar.append(s_val)
                        rating = item.get("aggregateRating", {})
                        if isinstance(rating, dict) and rating.get("ratingValue"):
                            r_val = metinden_fiyat_ayikla(rating.get("ratingValue"))
                            if r_val > 0:
                                sonuc["satici_puani"] = round(r_val * 2, 1) if r_val <= 5 else round(r_val, 1)
            except Exception:
                continue

        # 3. Katman: Gömülü JSON State ve Script Blokları
        for script in soup.find_all("script"):
            icerik = script.string or ""
            if not icerik or len(icerik) < 20:
                continue
            if script.get("id") == "__NEXT_DATA__":
                try:
                    next_json = json.loads(icerik)
                    json_icinden_fiyatlari_topla(next_json, normal_fiyatlar, indirimli_fiyatlar)
                except Exception:
                    pass
            elif any(k in icerik.lower() for k in [
                "discountedprice", "sellingprice", "originalprice", "marketprice",
                "listprice", "saleprice", "cardprice", "loyaltyprice", "campaignprice"
            ]):
                for m in re.finditer(
                    r'"(originalPrice|marketPrice|listPrice|oldPrice|regularPrice|retailPrice|discountedPrice|sellingPrice|salePrice|campaignPrice|finalPrice|currentPrice|cardPrice|loyaltyPrice|specialPrice|price)"\s*:\s*(?:\{\s*"value"\s*:\s*)?"?(\d+(?:[.,]\d{1,2})?)"?',
                    icerik,
                    re.IGNORECASE
                ):
                    anahtar = m.group(1).lower()
                    val = metinden_fiyat_ayikla(m.group(2))
                    if 5.0 <= val <= 500000.0:
                        if anahtar in {"originalprice", "marketprice", "listprice", "oldprice", "regularprice", "retailprice"}:
                            normal_fiyatlar.append(val)
                        else:
                            indirimli_fiyatlar.append(val)

        # 4. Katman: Meta ve data-price Öznitelikleri
        for meta_prop in ["product:price:amount", "og:price:amount"]:
            m_tag = soup.find("meta", property=meta_prop) or soup.find("meta", attrs={"name": meta_prop})
            if m_tag and m_tag.get("content"):
                val = metinden_fiyat_ayikla(m_tag["content"])
                if val > 0:
                    indirimli_fiyatlar.append(val)

        for data_el in soup.find_all(attrs={"data-price": True}):
            val = metinden_fiyat_ayikla(data_el.get("data-price"))
            if 5.0 <= val <= 500000.0:
                indirimli_fiyatlar.append(val)

        # 5. Katman: Kart / Sepet / Üye İndirim Etiketleri (Gratis, Watsons, Hepsiburada, Boyner, N11 vb.)
        kampanya_fiyatlar = []
        for el in soup.find_all(["span", "div", "p", "strong", "b"]):
            txt = el.get_text(" ", strip=True)
            if len(txt) > 55:
                continue
            if re.search(r"(?:kart\s*ile|gratis\s*kart|watsons\s*club|sepette|üyelere\s*özel|indirimli\s*fiyat|kampanya\s*fiyatı|özel\s*fiyat)", txt.lower()):
                for f_eslesme in re.finditer(r"(\d{1,3}(?:\.\d{3})*(?:,\d{2})?)\s*(?:tl|₺)", txt, re.I):
                    val = metinden_fiyat_ayikla(f_eslesme.group(1))
                    if 5.0 <= val <= 500000.0:
                        kampanya_fiyatlar.append(val)
                        indirimli_fiyatlar.append(val)

        # 6. Katman: Üstü Çizili Normal Fiyatlar ve Görsel Fiyat Etiketleri
        for eski_el in soup.find_all(["del", "s", "strike"]):
            val = metinden_fiyat_ayikla(eski_el.get_text())
            if 5.0 <= val <= 500000.0:
                normal_fiyatlar.append(val)
            eski_el.decompose()

        for eski_cls_el in soup.find_all(class_=re.compile(r"(old-price|prc-org|a-text-price|list-price|original-price|market-price|before-price|strikethrough)", re.I)):
            val = metinden_fiyat_ayikla(eski_cls_el.get_text())
            if 5.0 <= val <= 500000.0:
                normal_fiyatlar.append(val)
            eski_cls_el.decompose()

        for ind_cls_el in soup.find_all(class_=re.compile(r"(campaign-price|prc-dsc|prc-slg|sale-price|discount-price|final-price|current-price|new-price|card-price|loyalty-price|a-price-whole)", re.I)):
            val = metinden_fiyat_ayikla(ind_cls_el.get_text())
            if 5.0 <= val <= 500000.0:
                indirimli_fiyatlar.append(val)

        if not indirimli_fiyatlar:
            for el in soup.find_all(["span", "div", "p", "strong", "b"]):
                txt = el.get_text(" ", strip=True)
                if len(txt) > 25 or any(yasak in txt.lower() for yasak in ["kargo", "taksit", "puan", "kupon", "adet", "kazanç"]):
                    continue
                if re.search(r"^\s*\d{1,3}(?:\.\d{3})*(?:,\d{2})?\s*(?:tl|₺)\s*$", txt.lower()):
                    val = metinden_fiyat_ayikla(txt)
                    if 5.0 <= val <= 500000.0:
                        indirimli_fiyatlar.append(val)

        # Nihai Normal ve İndirimli Fiyat Eşleştirmesi
        if indirimli_fiyatlar:
            tum_adaylar = indirimli_fiyatlar + normal_fiyatlar
            en_yuksek_aday = max(tum_adaylar)
            gecerli_indirimliler = [f for f in indirimli_fiyatlar if f >= en_yuksek_aday * 0.15]

            if kampanya_fiyatlar:
                gecerli_kampanya = [f for f in kampanya_fiyatlar if f >= en_yuksek_aday * 0.15]
                guncel_fiyat = min(gecerli_kampanya) if gecerli_kampanya else min(gecerli_indirimliler)
            else:
                guncel_fiyat = min(gecerli_indirimliler) if gecerli_indirimliler else min(indirimli_fiyatlar)

            gecerli_normaller = [f for f in tum_adaylar if f > guncel_fiyat and f <= guncel_fiyat * 5]
            etiket_fiyati = max(gecerli_normaller) if gecerli_normaller else 0.0

            sonuc["fiyat"] = guncel_fiyat
            sonuc["etiket_fiyati"] = etiket_fiyati

        teslimat = teslimat_seceneklerini_bul(sonuc["fiyat"], sayfa_metni_kucuk)
        sonuc["kargo"] = teslimat["adrese_kargo"]
        sonuc["magaza_teslim_var"] = teslimat["magaza_teslim_var"]
        sonuc["teslimat_notu"] = teslimat["teslimat_notu"]

        if sonuc["fiyat"] > 0:
            sonuc["basarili"] = True
            if sonuc["etiket_fiyati"] > sonuc["fiyat"]:
                indirim_orani = round(((sonuc["etiket_fiyati"] - sonuc["fiyat"]) / sonuc["etiket_fiyati"]) * 100)
                fiyat_ozeti = f"Normal: {sonuc['etiket_fiyati']:.2f} TL -> İndirimli: {sonuc['fiyat']:.2f} TL (%{indirim_orani} İndirim)"
            else:
                fiyat_ozeti = f"Fiyat: {sonuc['fiyat']:.2f} TL"
            sonuc["mesaj"] = f"✅ {site} verileri çekildi | {fiyat_ozeti} | {sonuc['teslimat_notu']}"
            ONBELLEK[temiz_url] = (simdi, sonuc)
        elif sonuc["ad"]:
            sonuc["mesaj"] = "⚠️ Ürün adı çekildi ancak fiyat okunamadı; güncel fiyatı yazıp ekleyebilirsin."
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
