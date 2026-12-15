import { commonText, draftText } from '@/messages';
import { Button, Sheet, Text } from '@/ui';

import type { useDraftExit } from './useDraftExit';

type Exit = Pick<ReturnType<typeof useDraftExit>, 'leaving' | 'keep' | 'discard'>;

export function DraftExitSheet({ exit, kind }: { exit: Exit; kind: keyof typeof draftText.saving }) {
  if (!exit.leaving) return null;
  const saving = exit.leaving === 'saving';
  return (
    <Sheet visible title={saving ? draftText.saving[kind].title : draftText.leaveQuestion} onClose={exit.keep}
      footer={<>
        {/* A failed save must never put Leave under a tap meant for Keep editing. */}
        {!saving && <Button label={draftText.leave} block variant="danger" onPress={exit.discard} />}
        <Button label={commonText.keepEditing} block size="large" onPress={exit.keep} />
      </>}>
      <Text>{saving ? draftText.saving[kind].message : draftText.unsavedChanges}</Text>
    </Sheet>
  );
}
