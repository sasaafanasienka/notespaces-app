// Uniwind подключается импортом CSS-файла (`import '../global.css'` в `app/_layout.tsx`).
// Expo объявляет модуль `*.css` только в `expo/types`, а ссылка на них живёт в `expo-env.d.ts`,
// который в .gitignore. Декларация ниже делает проверку типов воспроизводимой на чистом клоне.
declare module '*.css';
