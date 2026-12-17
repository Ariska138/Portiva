import { useMutation } from '@tanstack/react-query';
import type { ProjectDetail } from '../../shared/dto';
import { api } from '../lib/api';
import { messageOf } from '../lib/errors';
import { queryClient, queryKeys } from '../lib/query';
import { useMe } from '../lib/queries';
import { Button, Card, H3, Hint } from './ui';
import { useToast } from './toast';

// Role akses pg-api: <slug>_app (baca-tulis) dan <slug>_visitor (baca saja). Dibuat sekali per project oleh developer.
// Password role tidak ditampilkan di sini, karena pg-api memakai SET ROLE dari server.
export function AccessRolesCard({ p }: { p: ProjectDetail }) {
  const toast = useToast();
  const me = useMe();
  const isDeveloper = me.data?.role === 'developer';

  const createMut = useMutation({
    mutationFn: () =>
      api(`/api/databases/${encodeURIComponent(p.slug)}/access-roles`, { method: 'POST' }),
    onSuccess: () => {
      toast('Role akses dibuat.');
      void queryClient.invalidateQueries({ queryKey: queryKeys.project(p.slug) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.projects });
    },
    onError: (err) => toast(messageOf(err)),
  });

  return (
    <Card>
      <H3>Role akses (pg-api)</H3>
      {p.hasAccessRoles ? (
        <Hint>
          Role <code>{p.slug}_app</code> (baca-tulis) dan <code>{p.slug}_visitor</code> (baca saja) sudah dibuat.
          Token API dipakai untuk memilih role ini sesuai scope-nya.
        </Hint>
      ) : (
        <>
          <Hint>
            Belum ada role akses. Tanpa role ini, pg-api tidak bisa menjalankan query untuk project ini.
          </Hint>
          {isDeveloper ? (
            <div className="mt-3">
              <Button disabled={createMut.isPending} onClick={() => createMut.mutate()}>
                {createMut.isPending ? 'Membuat…' : 'Buat role akses'}
              </Button>
            </div>
          ) : (
            <Hint>Hubungi developer untuk membuat role akses.</Hint>
          )}
        </>
      )}
    </Card>
  );
}
