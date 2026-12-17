import { useState } from 'react';
import type { FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useOutletContext } from 'react-router-dom';
import type { ProjectDetail, StorageTokenCreated, StorageVisibility } from '../../shared/dto';
import { Modal } from '../components/modal';
import { useToast } from '../components/toast';
import { Button, Card, Empty, ErrorBox, H3, Hint, Input, Select, thCls, tdCls, numCls } from '../components/ui';
import { api, fetchBlobUrl } from '../lib/api';
import { messageOf } from '../lib/errors';
import { bytes, dt } from '../lib/format';
import { queryClient } from '../lib/query';
import { useStorage, useStorageObjects } from '../lib/queries';

// Batas per file. Harus sama dengan STORAGE_MAX_OBJECT_BYTES di server.
const MAX_OBJECT_BYTES = 50 * 1024 * 1024;

// Gambar yang bisa diperkecil di server (sama dengan COMPRESSIBLE_TYPES di src/imgopt.ts).
const COMPRESSIBLE_IMAGES = ['image/jpeg', 'image/png', 'image/webp'];
// Sisi terpanjang hasil perkecilan. Dipilih untuk kebutuhan web umum.
const COMPRESS_MAX_DIM = 1024;

// Gambar yang bisa ditampilkan di pratinjau. SVG tidak dipakai: server mengirimnya sebagai lampiran.
function isPreviewableImage(contentType: string): boolean {
  return contentType.startsWith('image/') && contentType !== 'image/svg+xml';
}

// Setiap segmen path di-encode sendiri, supaya "/" tetap menjadi pemisah folder.
function encPath(key: string): string {
  return key.split('/').map(encodeURIComponent).join('/');
}

function tokenStatus(t: { revokedAt: string | null; expiresAt: string | null }): string {
  if (t.revokedAt) return 'Dicabut';
  if (t.expiresAt && new Date(t.expiresAt).getTime() <= Date.now()) return 'Kedaluwarsa';
  return 'Aktif';
}

export default function ProjectStorage() {
  const p = useOutletContext<ProjectDetail>();
  const slug = p.slug;
  const toast = useToast();
  const state = useStorage(slug);
  const base = `/api/databases/${encodeURIComponent(slug)}/storage`;

  const refresh = () => void queryClient.invalidateQueries({ queryKey: ['projects', slug, 'storage'] });

  // Form unggah, filter, dan token.
  const [folder, setFolder] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [filter, setFilter] = useState('');
  const [prefix, setPrefix] = useState('');
  const [after, setAfter] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [visibility, setVisibility] = useState<StorageVisibility>('private');
  const [visLoaded, setVisLoaded] = useState(false);
  const [tokenName, setTokenName] = useState('');
  const [tokenScope, setTokenScope] = useState<'read' | 'read_write'>('read');
  const [tokenDays, setTokenDays] = useState('90');
  const [compress, setCompress] = useState(true);
  const [preview, setPreview] = useState<{ key: string; url: string } | null>(null);
  const [created, setCreated] = useState<StorageTokenCreated | null>(null);

  if (state.data && !visLoaded && state.data.visibility) {
    setVisibility(state.data.visibility);
    setVisLoaded(true);
  }

  const objects = useStorageObjects(slug, prefix, after, state.data?.enabled === true);

  const enableMut = useMutation({
    mutationFn: () => api(`${base}/enable`, { method: 'POST' }),
    onSuccess: () => {
      toast('Penyimpanan file diaktifkan.');
      refresh();
    },
    onError: (err) => toast(messageOf(err)),
  });

  const visMut = useMutation({
    mutationFn: () => api(`${base}/visibility`, { method: 'PUT', body: { visibility } }),
    onSuccess: () => {
      toast('Visibilitas disimpan.');
      refresh();
    },
    onError: (err) => toast(messageOf(err)),
  });

  const uploadMut = useMutation({
    mutationFn: (key: string) => {
      const shrink = compress && file !== null && COMPRESSIBLE_IMAGES.includes(file.type);
      const query = shrink ? `?maxDim=${COMPRESS_MAX_DIM}` : '';
      return api(`${base}/objects/${encPath(key)}${query}`, {
        method: 'PUT',
        body: file,
        headers: { 'content-type': file?.type || 'application/octet-stream' },
      });
    },
    onSuccess: () => {
      toast('File diunggah.');
      setFile(null);
      refresh();
    },
    onError: (err) => toast(messageOf(err)),
  });

  const deleteMut = useMutation({
    mutationFn: (key: string) => api(`${base}/objects/${encPath(key)}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast('File dihapus.');
      refresh();
    },
    onError: (err) => toast(messageOf(err)),
  });

  const tokenMut = useMutation({
    mutationFn: () =>
      api<StorageTokenCreated>(`${base}/tokens`, {
        method: 'POST',
        body: { name: tokenName, scope: tokenScope, expiresInDays: Number(tokenDays) },
      }),
    onSuccess: (t) => {
      setCreated(t);
      setTokenName('');
      refresh();
    },
    onError: (err) => toast(messageOf(err)),
  });

  const revokeMut = useMutation({
    mutationFn: (id: number) => api(`${base}/tokens/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast('Token dicabut.');
      refresh();
    },
    onError: (err) => toast(messageOf(err)),
  });

  const onUpload = (e: FormEvent) => {
    e.preventDefault();
    if (!file) return toast('Pilih file dulu.');
    if (file.size > MAX_OBJECT_BYTES) return toast('Ukuran file melebihi batas 50 MB.');
    const folderClean = folder.trim().replace(/^\/+|\/+$/g, '');
    const key = folderClean ? `${folderClean}/${file.name}` : file.name;
    uploadMut.mutate(key);
  };

  const download = async (key: string) => {
    try {
      const url = await fetchBlobUrl(`${base}/objects/${encPath(key)}`);
      const a = document.createElement('a');
      a.href = url;
      a.download = key.split('/').pop() ?? 'file';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      toast(messageOf(err));
    }
  };

  // Pratinjau gambar lewat blob URL (bucket private butuh sesi). URL dicabut saat pratinjau ditutup.
  const openPreview = async (key: string) => {
    try {
      const url = await fetchBlobUrl(`${base}/objects/${encPath(key)}`);
      if (preview) URL.revokeObjectURL(preview.url);
      setPreview({ key, url });
    } catch (err) {
      toast(messageOf(err));
    }
  };

  const closePreview = () => {
    if (preview) URL.revokeObjectURL(preview.url);
    setPreview(null);
  };

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast('Tautan disalin.');
    } catch {
      toast('Tidak bisa menyalin. Salin manual.');
    }
  };

  const publicUrl = (key: string) => `${window.location.origin}/f/${encodeURIComponent(slug)}/${encPath(key)}`;

  if (state.isLoading) return <Hint>Memuat…</Hint>;
  if (state.error) return <ErrorBox>{messageOf(state.error)}</ErrorBox>;
  const s = state.data!;

  if (!s.enabled) {
    return (
      <Card>
        <H3>Penyimpanan file</H3>
        <Hint>
          Simpan, ubah, lihat, dan hapus file untuk project ini. Setiap project punya penyimpanan sendiri, dan total ukurannya
          mengikuti paket project. Maksimal 50 MB per file.
        </Hint>
        <Button className="mt-3" disabled={enableMut.isPending || p.status !== 'active'} onClick={() => enableMut.mutate()}>
          Aktifkan penyimpanan file
        </Button>
        {p.status !== 'active' && <Hint>Project harus aktif untuk mengaktifkan penyimpanan.</Hint>}
      </Card>
    );
  }

  const usedPct = s.planBytes > 0 ? Math.min(100, (s.usedBytes / s.planBytes) * 100) : 0;
  const items = objects.data?.items ?? [];

  return (
    <div className="grid gap-4">
      <Card>
        <H3>Pemakaian</H3>
        <Hint>Bucket: <code>{s.bucket}</code></Hint>
        <p className={`mt-2 text-sm ${numCls}`}>
          {bytes(s.usedBytes)} dari {bytes(s.planBytes)} dipakai
        </p>
        <div className="mt-1 h-2 w-full overflow-hidden rounded bg-line">
          <div className="h-2 bg-accent" style={{ width: `${usedPct}%` }} />
        </div>
        <form
          className="mt-4 flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            visMut.mutate();
          }}
        >
          <label className="grid gap-1 text-sm">
            Visibilitas
            <Select value={visibility} onChange={(e) => setVisibility(e.target.value as StorageVisibility)}>
              <option value="private">Private (wajib token)</option>
              <option value="public">Public (bisa dibuka tanpa login)</option>
            </Select>
          </label>
          <Button type="submit" size="sm" disabled={visMut.isPending || visibility === s.visibility}>
            Simpan
          </Button>
        </form>
      </Card>

      <Card>
        <H3>Unggah file</H3>
        <Hint>Nama yang sama akan menimpa file lama. Folder boleh kosong, contoh: <code>foto/2026</code>.</Hint>
        <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={onUpload}>
          <label className="grid gap-1 text-sm">
            Folder
            <Input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="(root)" />
          </label>
          <label className="grid gap-1 text-sm">
            Berkas
            <input type="file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="text-sm" />
          </label>
          {file && COMPRESSIBLE_IMAGES.includes(file.type) && (
            <label className="flex items-center gap-2 pb-2 text-sm">
              <input type="checkbox" checked={compress} onChange={(e) => setCompress(e.target.checked)} />
              Perkecil gambar (sisi terpanjang maks {COMPRESS_MAX_DIM} px)
            </label>
          )}
          <Button type="submit" disabled={!file || uploadMut.isPending}>
            {uploadMut.isPending ? 'Mengunggah…' : 'Unggah'}
          </Button>
        </form>
      </Card>

      <Card>
        <H3>Daftar file</H3>
        <form
          className="mt-2 flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setPrefix(filter.trim());
            setAfter('');
            setHistory([]);
          }}
        >
          <label className="grid gap-1 text-sm">
            Awalan (folder)
            <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="foto/" />
          </label>
          <Button type="submit" variant="ghost" size="sm">
            Terapkan
          </Button>
        </form>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr>
                <th className={thCls}>Nama</th>
                <th className={thCls}>Ukuran</th>
                <th className={thCls}>Tipe</th>
                <th className={thCls}>Diubah</th>
                <th className={thCls}>Aksi</th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 && <Empty colSpan={5}>{objects.isLoading ? 'Memuat…' : 'Belum ada file.'}</Empty>}
              {items.map((f) => (
                <tr key={f.key}>
                  <td className={`${tdCls} break-all`}>{f.key}</td>
                  <td className={`${tdCls} ${numCls}`}>{bytes(f.size)}</td>
                  <td className={tdCls}>{f.contentType}</td>
                  <td className={tdCls}>{dt(f.updatedAt)}</td>
                  <td className={`${tdCls} whitespace-nowrap`}>
                    {isPreviewableImage(f.contentType) && (
                      <>
                        <Button size="sm" variant="ghost" onClick={() => openPreview(f.key)}>
                          Lihat
                        </Button>{' '}
                      </>
                    )}
                    <Button size="sm" variant="ghost" onClick={() => download(f.key)}>
                      Unduh
                    </Button>{' '}
                    {s.visibility === 'public' && (
                      <Button size="sm" variant="ghost" onClick={() => copy(publicUrl(f.key))}>
                        Salin tautan
                      </Button>
                    )}{' '}
                    <Button
                      size="sm"
                      variant="danger"
                      disabled={deleteMut.isPending}
                      onClick={() => {
                        if (window.confirm(`Hapus "${f.key}"?`)) deleteMut.mutate(f.key);
                      }}
                    >
                      Hapus
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mt-3 flex gap-2">
          <Button size="sm" variant="ghost" disabled={history.length === 0} onClick={() => {
            const prev = [...history];
            const last = prev.pop() ?? '';
            setHistory(prev);
            setAfter(last);
          }}>
            Sebelumnya
          </Button>
          <Button size="sm" variant="ghost" disabled={!objects.data?.nextCursor} onClick={() => {
            setHistory([...history, after]);
            setAfter(objects.data?.nextCursor ?? '');
          }}>
            Berikutnya
          </Button>
        </div>
      </Card>

      <Card>
        <H3>Token akses (file private)</H3>
        <Hint>
          Aplikasi memakai header <code>Authorization: Bearer pgp_st_…</code> dengan <code>/v1/projects/{slug}/storage/objects</code>.
          Scope <em>read</em> hanya membaca, <em>read_write</em> juga bisa mengunggah dan menghapus. Token asli hanya tampil sekali.
        </Hint>
        {created && (
          <div className="mt-3 rounded border border-line p-3">
            <p className="text-sm">Simpan token ini sekarang. Tidak akan ditampilkan lagi.</p>
            <code className="mt-2 block break-all text-xs">{created.token}</code>
            <div className="mt-2 flex gap-2">
              <Button size="sm" variant="ghost" onClick={() => copy(created.token)}>Salin token</Button>
              <Button size="sm" variant="ghost" onClick={() => setCreated(null)}>Sudah disimpan</Button>
            </div>
          </div>
        )}
        <form
          className="mt-3 flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            tokenMut.mutate();
          }}
        >
          <label className="grid gap-1 text-sm">
            Nama
            <Input value={tokenName} onChange={(e) => setTokenName(e.target.value)} maxLength={80} placeholder="contoh: web-app" required />
          </label>
          <label className="grid gap-1 text-sm">
            Scope
            <Select value={tokenScope} onChange={(e) => setTokenScope(e.target.value as 'read' | 'read_write')}>
              <option value="read">Baca saja</option>
              <option value="read_write">Baca & tulis</option>
            </Select>
          </label>
          <label className="grid gap-1 text-sm">
            Masa berlaku
            <Select value={tokenDays} onChange={(e) => setTokenDays(e.target.value)}>
              <option value="30">30 hari</option>
              <option value="90">90 hari</option>
              <option value="365">365 hari</option>
            </Select>
          </label>
          <Button type="submit" disabled={tokenMut.isPending || !tokenName.trim()}>Buat token</Button>
        </form>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr>
                <th className={thCls}>Nama</th>
                <th className={thCls}>Prefix</th>
                <th className={thCls}>Scope</th>
                <th className={thCls}>Berlaku sampai</th>
                <th className={thCls}>Status</th>
                <th className={thCls} />
              </tr>
            </thead>
            <tbody>
              {s.tokens.length === 0 && <Empty colSpan={6}>Belum ada token.</Empty>}
              {s.tokens.map((t) => (
                <tr key={t.id}>
                  <td className={tdCls}>{t.name}</td>
                  <td className={`${tdCls} font-mono text-xs`}>{t.prefix}…</td>
                  <td className={tdCls}>{t.scope === 'read' ? 'Baca' : 'Baca & tulis'}</td>
                  <td className={tdCls}>{t.expiresAt ? dt(t.expiresAt) : 'Tanpa batas'}</td>
                  <td className={tdCls}>{tokenStatus(t)}</td>
                  <td className={tdCls}>
                    {!t.revokedAt && (
                      <Button size="sm" variant="danger" disabled={revokeMut.isPending} onClick={() => revokeMut.mutate(t.id)}>
                        Cabut
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      {preview && (
        <Modal title={preview.key} onClose={closePreview}>
          {(close) => (
            <div className="grid gap-3">
              <img src={preview.url} alt={preview.key} className="max-h-[70vh] w-full object-contain" />
              <div className="flex justify-end">
                <Button variant="ghost" onClick={close}>
                  Tutup
                </Button>
              </div>
            </div>
          )}
        </Modal>
      )}
    </div>
  );
}
