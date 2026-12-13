import { useRef, useState, type ReactNode } from 'react';
import { StyleSheet, useWindowDimensions, View, type TextInputInstance } from 'react-native';

import type { Hypothesis } from '@/api/schemas';
import { commonText, visitText } from '@/messages';
import { Button, color, haptics, Icon, Meter, PressableScale, radius, Sheet, space, Text, TextField, type IconName } from '@/ui';
import { percent } from '@/ui/format';

type TextSheetProps = {
  visible: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  label: string;
  placeholder?: string;
  initial?: string;
  onChange?: (text: string) => void;
  maxLength: number;
  required?: boolean;
  confirmLabel: string;
  danger?: boolean;
  onSubmit: (text: string) => void;
  testID?: string;
};

/** One free-text entry: a typed answer, a note, a reason. */
export function TextSheet({ visible, onClose, title, subtitle, label, placeholder, initial = '', onChange, maxLength, required = true, confirmLabel, danger, onSubmit, testID }: TextSheetProps) {
  const field = useRef<TextInputInstance>(null);
  const { height } = useWindowDimensions();
  const [text, setText] = useState(initial);
  const trimmed = text.trim();
  const unchanged = !!initial && trimmed === initial.trim();
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      focusOnShow={field}
      title={title}
      subtitle={subtitle}
      testID={testID}
      footer={
        <Button label={confirmLabel} variant={danger ? 'danger' : 'primary'} size="large" block disabled={unchanged || (required && !trimmed)} onPress={() => onSubmit(trimmed)} testID={testID ? `${testID}-submit` : undefined} />
      }
    >
      <TextField ref={field} style={height < 650 && styles.shortAnswer} label={label} value={text} onChangeText={(value) => {
        setText(value);
        onChange?.(value);
      }} placeholder={placeholder} multiline maxLength={maxLength} testID={testID ? `${testID}-input` : undefined} />
    </Sheet>
  );
}

type ReasonSheetProps<T extends string> = {
  visible: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  reasons: Record<T, string>;
  noteLabel: string;
  noteMax: number;
  confirmLabel: string;
  danger?: boolean;
  children?: ReactNode;
  onSubmit: (reason: T, note: string) => void;
  testID?: string;
};

/** Pick one reason, optionally explain. Used for skip, feedback and abandon. */
export function ReasonSheet<T extends string>({ visible, onClose, title, subtitle, reasons, noteLabel, noteMax, confirmLabel, danger, children, onSubmit, testID }: ReasonSheetProps<T>) {
  const [reason, setReason] = useState<T | null>(null);
  const [note, setNote] = useState('');
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title={title}
      subtitle={subtitle}
      testID={testID}
      footer={
        <Button
          label={confirmLabel}
          variant={danger ? 'danger' : 'primary'}
          size="large"
          block
          disabled={!reason}
          onPress={() => reason && onSubmit(reason, note.trim())}
          testID={testID ? `${testID}-submit` : undefined}
        />
      }
    >
      <View style={styles.options} accessibilityRole="radiogroup" accessibilityLabel={title}>
        {(Object.keys(reasons) as T[]).map((key) => {
          const selected = key === reason;
          return (
            <PressableScale
              key={key}
              depth={0.98}
              onPress={() => {
                haptics.tap();
                setReason(key);
              }}
              accessibilityRole="radio"
              accessibilityLabel={reasons[key]}
              aria-checked={selected}
              style={[styles.option, selected && styles.optionOn]}
              testID={testID ? `${testID}-${key}` : undefined}
            >
              <Icon name={selected ? 'radiobox-marked' : 'radiobox-blank'} size={24} tint={selected ? color.action.primary : color.text.muted} />
              <Text variant="bodyStrong" style={styles.flex}>
                {reasons[key]}
              </Text>
            </PressableScale>
          );
        })}
      </View>
      {children}
      <TextField label={noteLabel} value={note} onChangeText={setNote} multiline maxLength={noteMax} hint={commonText.optional} />
    </Sheet>
  );
}

export function HypothesesSheet({ visible, onClose, hypotheses }: { visible: boolean; onClose: () => void; hypotheses: Hypothesis[] }) {
  const sorted = [...hypotheses].sort((a, b) => b.likelihood - a.likelihood);
  return (
    <Sheet visible={visible} onClose={onClose} title={visitText.possibilities} subtitle={visitText.updating}>
      {sorted.length === 0 ? (
        <Text variant="callout" tone="secondary">
          {visitText.noneYet}
        </Text>
      ) : (
        sorted.map((h, index) => (
          <View key={h.cause} style={styles.hypothesis}>
            <View style={styles.hypothesisTop}>
              <Text variant={index === 0 ? 'headline' : 'body'} style={styles.flex}>
                {h.cause}
              </Text>
              <Text variant="bodyStrong" tone={index === 0 ? 'action' : 'secondary'} style={styles.tabular}>
                {percent(h.likelihood)}
              </Text>
            </View>
            <Meter value={h.likelihood} label={visitText.likelihood(h.cause)} tone={index === 0 ? 'brand' : 'unverified'} />
          </View>
        ))
      )}
    </Sheet>
  );
}

export type MenuItem = { icon: IconName; label: string; detail?: string; danger?: boolean; onPress: () => void; testID?: string };

export function MenuSheet({ visible, onClose, title, items }: { visible: boolean; onClose: () => void; title: string; items: MenuItem[] }) {
  return (
    <Sheet visible={visible} onClose={onClose} title={title}>
      {items.map((item) => (
        <PressableScale
          key={item.label}
          depth={0.98}
          onPress={() => {
            onClose();
            item.onPress();
          }}
          accessibilityRole="button"
          accessibilityLabel={item.label}
          style={styles.menuRow}
          testID={item.testID}
        >
          <View style={[styles.menuIcon, item.danger && styles.menuIconDanger]}>
            <Icon name={item.icon} size={22} tint={item.danger ? color.danger.text : color.action.primary} />
          </View>
          <View style={styles.flex}>
            <Text variant="bodyStrong" tone={item.danger ? 'danger' : 'primary'}>
              {item.label}
            </Text>
            {item.detail ? (
              <Text variant="footnote" tone="secondary">
                {item.detail}
              </Text>
            ) : null}
          </View>
        </PressableScale>
      ))}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  shortAnswer: { minHeight: 76, maxHeight: 112 },
  options: { gap: space.sm },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    minHeight: 56,
    paddingHorizontal: space.md,
    borderRadius: radius.button,
    borderWidth: 1.5,
    borderColor: color.border.subtle,
    backgroundColor: color.bg.canvas,
  },
  optionOn: { borderColor: color.action.primary, backgroundColor: color.action.secondaryBg },
  flex: { flex: 1, gap: 2 },
  hypothesis: { gap: space.sm, paddingVertical: space.sm },
  hypothesisTop: { flexDirection: 'row', alignItems: 'baseline', gap: space.md },
  tabular: { fontVariant: ['tabular-nums'] },
  menuRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 60, paddingVertical: space.xs },
  menuIcon: { width: 40, height: 40, borderRadius: 12, backgroundColor: color.action.secondaryBg, alignItems: 'center', justifyContent: 'center' },
  menuIconDanger: { backgroundColor: color.danger.bg },
});
