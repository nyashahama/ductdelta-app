import { Button, Sheet, Text } from '@/ui';

import type { useDraftExit } from './useDraftExit';

type Exit = Pick<ReturnType<typeof useDraftExit>, 'leaving' | 'keep' | 'discard'>;

export function DraftExitSheet({ exit, name }: { exit: Exit; name: 'reading' | 'repair draft' | 'job draft' }) {
  if (!exit.leaving) return null;
  const saving = exit.leaving === 'saving';
  return (
    <Sheet visible title={saving ? `Saving ${name}` : 'Leave without saving?'} onClose={exit.keep}
      footer={<>
        {/* A failed save must never put Leave under a tap meant for Keep editing. */}
        {!saving && <Button label="Leave without saving" block variant="danger" onPress={exit.discard} />}
        <Button label="Keep editing" block size="large" onPress={exit.keep} />
      </>}>
      <Text>{saving ? `Waiting for this phone to save your ${name}.`
        : 'Your latest changes will be lost. Any earlier draft saved on this phone will stay as it was.'}</Text>
    </Sheet>
  );
}
