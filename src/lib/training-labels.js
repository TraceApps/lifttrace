// Exercise categories and program goals in the app's language. The stored
// value is an id ("chest", "bulking"); one we don't know shows as it is.
const CATEGORY_KEYS = {
  chest: 'statistics.categories.chest', back: 'statistics.categories.back',
  shoulders: 'statistics.categories.shoulders', arms: 'statistics.categories.arms',
  legs: 'statistics.categories.legs', core: 'statistics.categories.core',
  cardio: 'statistics.categories.cardio', full_body: 'training.full_body', other: 'training.other',
};
const GOAL_KEYS = {
  cutting: 'training.goals.cutting', bulking: 'training.goals.bulking',
  maintenance: 'training.goals.maintenance', strength: 'training.goals.strength',
  endurance: 'training.goals.endurance', general: 'training.goals.general',
};
const label = (keys, id, t) => {
  const known = String(id).toLowerCase();
  return Object.hasOwn(keys, known) ? t(keys[known]) : id;
};

export const categoryLabel = (id, t) => (id ? label(CATEGORY_KEYS, id, t) : t('statistics.categories.other'));
export const goalLabel = (id, t) => (id ? label(GOAL_KEYS, id, t) : '');
