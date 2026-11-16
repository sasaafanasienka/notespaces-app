/**
 * Построители правок пунктов для порта сессии (E9-S2, AC2–AC4; AD-27, AD-38).
 *
 * Зачем отдельный модуль. Экран и срез действий не имеют права импортировать
 * движок: `features/edit-checklist` не импортирует `shared/lib` (AD-50), а
 * страница — тем более. Поэтому «что именно меняется» описывается здесь, на слое
 * сущности, а применяет это единственная дверь записи `commitChecklistMutation`
 * (`shared/lib/content`): схема → поколение → предел → `applyUpdate` →
 * `commitLocalUpdate`. Ни одной транзакции и ни одной строки SQL здесь нет: модуль
 * только описывает, что меняется.
 *
 * Почему функции возвращают мутацию, а не применяют её. Мутация исполняется дверью
 * на клоне документа: предел проверяется **до** применения, а отказ не оставляет
 * изменённого документа. Если бы построитель писал в живой `Y.Doc`, эта гарантия
 * исчезла бы.
 *
 * Почему «пункт не найден» — не отказ, а отсутствие правки. Пункт мог быть удалён
 * другим действием: `setItemText` в таком случае не создаёт его заново и не
 * бросает — дверь увидит пустой апдейт и вернёт `seq: null`. Выдуманного кода
 * «пункт не найден» в словаре нет, а `CHECKLIST_UNSUPPORTED_ITEM` означал бы
 * «документ вне схемы» — это было бы ложью (AD-38).
 */

import * as Y from 'yjs';

import {
  findLiveItemIndex,
  insertItem,
  moveItem,
  removeItemById,
  setItemChecked,
  setItemText,
  type ChecklistMutation,
} from '@/shared/lib/content';

/** Живой `Y.Map` пункта по `id`; `null` — пункта нет. */
function findItemMap(items: Y.Array<unknown>, itemId: string): Y.Map<unknown> | null {
  const index = findLiveItemIndex(items, itemId);

  if (index < 0) {
    return null;
  }

  const entry = items.get(index);

  return entry instanceof Y.Map ? entry : null;
}

/**
 * Добавление пункта (AC2): новый ULID, пустой `Y.Text`, `checked = false`, конец.
 *
 * `id` генерирует общий `createUlid` внутри `insertItem`, поэтому два нажатия не
 * могут дать один `id`, а удалённый идентификатор не возвращается (контракт:
 * «Item IDs are never reused»). Дубликат всё равно отвергается дверью —
 * `CHECKLIST_DUPLICATE_ITEM_ID`, — если бы генератор когда-нибудь повторился.
 */
export function addChecklistItemMutation(): ChecklistMutation {
  return (items) => {
    insertItem(items, {});
  };
}

/**
 * Правка текста пункта (AC3): минимальный diff в том же `Y.Text`.
 *
 * Пишется только текст: `id` и `checked` не трогаются, `Y.Map`/`Y.Text`
 * сохраняются, а общий префикс и суффикс не переписываются — правка одного
 * символа в середине не заменяет весь текст (`setItemText`).
 */
export function setChecklistItemTextMutation(itemId: string, text: string): ChecklistMutation {
  return (items) => {
    const item = findItemMap(items, itemId);

    if (item === null) {
      return;
    }

    setItemText(item, text);
  };
}

/**
 * Удаление пункта (AC4): исчезает ровно один, порядок остальных сохраняется.
 *
 * `removeItemById` возвращает `false` для уже удалённого пункта: это не ошибка
 * (пункта нет), и дверь просто не увидит изменения.
 */
export function removeChecklistItemMutation(itemId: string): ChecklistMutation {
  return (items) => {
    removeItemById(items, itemId);
  };
}

/**
 * Перестановка пункта (E9-S3, AC1, AC2; AD-4).
 *
 * `moveItem` пересоздаёт пункт с тем же `id`, тем же текстом и тем же `checked` и
 * удаляет старый — одной транзакцией двери записи. Отказы приходят типизированным
 * исключением: неизвестный `id` — `CHECKLIST_UNSUPPORTED_ITEM`, позиция вне
 * документа — `CHECKLIST_MOVE_OUT_OF_BOUNDS`; дверь превращает их в код и не
 * оставляет ни строки, ни кадра. Выдуманного «пункт не найден» здесь нет: это и
 * есть неизвестный пункт.
 */
export function moveChecklistItemMutation(itemId: string, toIndex: number): ChecklistMutation {
  return (items) => {
    moveItem(items, itemId, toIndex);
  };
}

/**
 * Отметка пункта в документе (E9-S3, AC3; AD-20, AD-49).
 *
 * Только документный режим: этот построитель зовут там, где `checked` документа
 * авторитетен (нет расписания или `ONE_TIME`). Для `CHECKLIST` + `RECURRING`
 * авторитетен overlay дня, и сюда ход не приходит — режим решает
 * `checklistCheckAction`, а не этот модуль.
 *
 * Пункт не найден — не отказ и не создание: удалённый пункт не воскресает, а дверь
 * увидит пустой апдейт и вернёт `seq: null`.
 */
export function setChecklistItemCheckedMutation(
  itemId: string,
  checked: boolean,
): ChecklistMutation {
  return (items) => {
    const item = findItemMap(items, itemId);

    if (item === null) {
      return;
    }

    setItemChecked(item, checked);
  };
}
