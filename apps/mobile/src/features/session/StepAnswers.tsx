import { StyleSheet, View } from 'react-native';

import type { StoredStepCard } from '@/api/schemas';
import { commonText, readingText, visitText } from '@/messages';
import { Banner, Button, color, Icon, Text } from '@/ui';

import type { Response } from './model';
import { responseText } from './StepHistory';

type Props = {
  card: StoredStepCard;
  previous?: Response | null;
  awaitingTranscript: boolean;
  onChoose: (choice: string) => void;
  onType: () => void;
  onPhoto: () => void;
  onCorrect: () => void;
};

export function PreviousAnswer({ previous, onCorrect }: Pick<Props, 'previous' | 'onCorrect'>) {
  if (!previous) return null;
  return (
    <View style={[styles.savedAnswer, previous.kind !== 'reading' && styles.wrapText]}>
      <Icon name="check-all" tint={color.verified.text} size={20} />
      <Text variant="subhead" style={styles.previous} numberOfLines={previous.kind === 'reading' ? undefined : 3}>{
        previous.kind === 'reading' ? readingText.valueSaved(responseText(previous)) : visitText.youRecorded(responseText(previous))
      }</Text>
      <Button label={commonText.correct} variant="quiet" iconRight="pencil-outline" onPress={onCorrect} testID="correct-last" />
    </View>
  );
}

export function StepAnswers({ card, previous, awaitingTranscript, onChoose, onType, onPhoto, onCorrect }: Props) {
  if (card.escalation) return null;
  const choices = card.choices ?? [];
  const openQuestion = card.kind === 'ask' && !choices.length;
  return (
    <>
      <PreviousAnswer previous={previous} onCorrect={onCorrect} />
      {awaitingTranscript ? (
        <Banner tone="info" icon="microphone-outline" title={visitText.voiceRecorded}>
          {visitText.voiceFallback}
        </Banner>
      ) : null}
      {openQuestion || awaitingTranscript ? (
        <Button label={commonText.typeAnswer} iconRight="keyboard-outline" size="large" block
          variant={openQuestion ? 'primary' : 'secondary'} onPress={onType} testID="type-answer" />
      ) : null}
      {choices.length ? <Choices choices={choices} onChoose={onChoose} /> : null}
      {card.kind === 'inspect' && !choices.length ? (
        <Button label={commonText.takePhoto} iconRight="camera-outline" size="large" block onPress={onPhoto} testID="inspect-photo" />
      ) : null}
    </>
  );
}

function Choices({ choices, onChoose }: { choices: string[]; onChoose: (choice: string) => void }) {
  return (
    <View style={styles.choiceList}>
      {choices.map(choice => (
        <Button key={choice} label={choice} variant="secondary" size="large" block
          onPress={() => onChoose(choice)} testID={`choice-${choice}`} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wrapText: { paddingVertical: 8 },
  previous: { flex: 1, minWidth: 0, fontFamily: 'Geist-600' },
  choiceList: { gap: 10 },
  savedAnswer: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, borderRadius: 15, backgroundColor: color.bg.surface, minHeight: 58 },
});
