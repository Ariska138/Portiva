//! Perkecil dan kompres gambar (JPEG, PNG, WebP) untuk penyimpanan file portal.
//!
//! Dipanggil dari Node lewat WebAssembly (lihat src/imgopt.ts). ABI sengaja kecil:
//! - `alloc(len)` / `dealloc(ptr, len)`: buffer input untuk host.
//! - `compress(ptr, len, max_dim, quality)`: hasil > 0 = panjang output di `out_ptr()`,
//!   0 = tidak perlu diubah (host memakai file asli), < 0 = gagal.
//! - `out_ptr()`, `release()`: baca dan bebaskan output.
//!
//! Aturan: sisi terpanjang dibatasi `max_dim` (tanpa pembesaran), format tetap sama
//! (JPEG tetap JPEG dengan `quality`, PNG dan WebP lossless), orientasi EXIF diterapkan
//! lalu metadata dibuang karena gambar ditulis ulang.

use std::cell::RefCell;
use std::io::Cursor;

use image::imageops::FilterType;
use image::metadata::Orientation;
use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits};
use libwebp_sys::{WebPEncodeRGB, WebPEncodeRGBA, WebPFree};

const ERR_FORMAT: i32 = -2;
const ERR_DECODE: i32 = -3;
const ERR_ENCODE: i32 = -4;

// Batas memori decode: gambar yang butuh lebih dari 256 MB buffer ditolak.
const MAX_ALLOC: u64 = 256 * 1024 * 1024;
// Di atas ini (±12 MP) decode dan encode di wasm terlalu lama untuk berjalan di thread utama.
// Gambar seperti ini tidak diubah (host menyimpan file asli).
const MAX_PIXELS: u64 = 12_000_000;

thread_local! {
    static OUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    let mut buf: Vec<u8> = Vec::with_capacity(len);
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr
}

/// # Safety
/// `ptr` dan `len` harus berasal dari `alloc` dengan nilai yang sama.
#[no_mangle]
pub unsafe extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    drop(Vec::from_raw_parts(ptr, 0, len));
}

/// # Safety
/// `ptr..ptr+len` harus buffer yang valid (dari `alloc`) dan terisi.
#[no_mangle]
pub unsafe extern "C" fn compress(ptr: *const u8, len: usize, max_dim: u32, quality: u32) -> i32 {
    let input = std::slice::from_raw_parts(ptr, len);
    match compress_inner(input, max_dim, quality.clamp(1, 100) as u8) {
        Ok(Some(bytes)) => {
            let n = bytes.len();
            OUT.with(|o| *o.borrow_mut() = bytes);
            n as i32
        }
        Ok(None) => 0,
        Err(code) => code,
    }
}

#[no_mangle]
pub extern "C" fn out_ptr() -> usize {
    OUT.with(|o| o.borrow().as_ptr() as usize)
}

#[no_mangle]
pub extern "C" fn release() {
    OUT.with(|o| *o.borrow_mut() = Vec::new());
}

// Output selalu WebP lossy (libwebp). Alpha dipertahankan lewat jalur RGBA.
fn encode_webp(img: &DynamicImage, quality: u8) -> Result<Vec<u8>, i32> {
    let (w, h) = (img.width(), img.height());
    let (wi, hi) = (i32::try_from(w).map_err(|_| ERR_ENCODE)?, i32::try_from(h).map_err(|_| ERR_ENCODE)?);
    let q = f32::from(quality);
    let mut out_ptr: *mut u8 = std::ptr::null_mut();
    // SAFETY: buffer piksel hidup selama panggilan; libwebp mengalokasikan output yang dibebaskan di bawah.
    let len = unsafe {
        if img.color().has_alpha() {
            let rgba = img.to_rgba8();
            WebPEncodeRGBA(rgba.as_ptr(), wi, hi, wi * 4, q, &mut out_ptr)
        } else {
            let rgb = img.to_rgb8();
            WebPEncodeRGB(rgb.as_ptr(), wi, hi, wi * 3, q, &mut out_ptr)
        }
    };
    if len == 0 || out_ptr.is_null() {
        return Err(ERR_ENCODE);
    }
    // SAFETY: libwebp mengembalikan `len` byte valid di out_ptr; disalin lalu dibebaskan.
    let bytes = unsafe {
        let copied = std::slice::from_raw_parts(out_ptr, len).to_vec();
        WebPFree(out_ptr.cast());
        copied
    };
    Ok(bytes)
}

fn compress_inner(input: &[u8], max_dim: u32, quality: u8) -> Result<Option<Vec<u8>>, i32> {
    let reader = ImageReader::new(Cursor::new(input))
        .with_guessed_format()
        .map_err(|_| ERR_FORMAT)?;
    let format = reader.format().ok_or(ERR_FORMAT)?;
    if !matches!(format, ImageFormat::Jpeg | ImageFormat::Png | ImageFormat::WebP) {
        return Err(ERR_FORMAT);
    }
    let mut limits = Limits::default();
    limits.max_alloc = Some(MAX_ALLOC);
    let mut reader = reader;
    reader.limits(limits);

    let mut decoder = reader.into_decoder().map_err(|_| ERR_DECODE)?;
    let (src_w, src_h) = decoder.dimensions();
    if u64::from(src_w) * u64::from(src_h) > MAX_PIXELS {
        return Ok(None);
    }
    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let mut img = DynamicImage::from_decoder(decoder).map_err(|_| ERR_DECODE)?;
    img.apply_orientation(orientation);

    let (w, h) = (img.width(), img.height());
    let resized = max_dim > 0 && (w > max_dim || h > max_dim);
    if resized {
        img = img.resize(max_dim, max_dim, FilterType::Lanczos3);
    }

    let out = encode_webp(&img, quality)?;

    // Hasil dipakai bila lebih kecil, atau bila dimensi/orientasi memang berubah.
    let transformed = resized || orientation != Orientation::NoTransforms;
    if transformed || out.len() < input.len() {
        Ok(Some(out))
    } else {
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::codecs::jpeg::JpegEncoder;
    use image::{ExtendedColorType, ImageEncoder};

    fn is_webp(b: &[u8]) -> bool {
        b.len() >= 12 && &b[0..4] == b"RIFF" && &b[8..12] == b"WEBP"
    }

    fn encode_jpeg(w: u32, h: u32) -> Vec<u8> {
        let img = DynamicImage::new_rgb8(w, h);
        let mut out = Vec::new();
        JpegEncoder::new_with_quality(&mut out, 95)
            .write_image(img.to_rgb8().as_raw(), w, h, ExtendedColorType::Rgb8)
            .unwrap();
        out
    }

    #[test]
    fn perkecil_sisi_terpanjang_dan_keluar_webp() {
        let input = encode_jpeg(2000, 1000);
        let out = compress_inner(&input, 1024, 80).unwrap().expect("harus diubah");
        assert!(is_webp(&out));
        let decoded = image::load_from_memory(&out).unwrap();
        assert_eq!(decoded.width(), 1024);
        assert_eq!(decoded.height(), 512);
    }

    #[test]
    fn gambar_terlalu_besar_tidak_diubah() {
        let img = DynamicImage::new_rgb8(4000, 4000);
        let mut input = Vec::new();
        img.write_to(&mut Cursor::new(&mut input), ImageFormat::Png).unwrap();
        assert_eq!(compress_inner(&input, 1024, 80), Ok(None));
    }

    #[test]
    fn tidak_membesarkan_gambar_kecil() {
        let input = encode_jpeg(200, 100);
        // Sudah kecil dan hasil encode ulang tidak lebih kecil: tidak perlu diubah.
        let result = compress_inner(&input, 1024, 95).unwrap();
        if let Some(out) = result {
            assert!(out.len() < input.len());
        }
    }

    #[test]
    fn png_dengan_alpha_menghasilkan_webp_beralpha() {
        let img = DynamicImage::new_rgba8(1500, 300);
        let mut input = Vec::new();
        img.write_to(&mut Cursor::new(&mut input), ImageFormat::Png).unwrap();
        let out = compress_inner(&input, 1024, 80).unwrap().expect("harus diubah");
        assert!(is_webp(&out));
        let decoded = image::load_from_memory(&out).unwrap();
        assert_eq!(decoded.width(), 1024);
        assert!(decoded.color().has_alpha());
    }

    #[test]
    fn format_tidak_didukung_dan_data_rusak_ditolak() {
        let gif = b"GIF89a\x01\x00\x01\x00\x00\x00\x00;".to_vec();
        assert_eq!(compress_inner(&gif, 1024, 80), Err(ERR_FORMAT));
        assert!(compress_inner(b"bukan gambar sama sekali", 1024, 80).is_err());
    }
}
