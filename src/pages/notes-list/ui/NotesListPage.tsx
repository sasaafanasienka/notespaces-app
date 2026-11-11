import { Text, View } from 'react-native';

import { APP_NAME, APP_VERSION } from '@/shared/config';

export function NotesListPage() {
  return (
    <View>
      <Text>{`${APP_NAME} v${APP_VERSION}`}</Text>
      <Text>Список заметок появится в Story 1.6</Text>
    </View>
  );
}
