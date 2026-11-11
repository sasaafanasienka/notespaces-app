// Стили Uniwind/Tailwind (AD-52, AD-53): точка входа CSS должна быть импортирована один раз,
// в корневом layout приложения, иначе классы не попадут в бандл.
import '../global.css';

import { Stack } from 'expo-router';

import { AppProviders } from './providers';

export default function RootLayout() {
  return (
    <AppProviders>
      <Stack screenOptions={{ headerShown: false }} />
    </AppProviders>
  );
}
