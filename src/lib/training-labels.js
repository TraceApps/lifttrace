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

// Muscle and equipment names as the exercise libraries and the editor store
// them ("front delts", "Biceps brachii", "E-Z Curl Bar"), each with a text at
// training.muscles.* or training.equipment.*. Only what's shown is translated:
// filters and saved exercises keep the stored value.
export const MUSCLE_IDS = `
  chest back shoulders arms legs core biceps triceps forearms quads hamstrings glutes
  calves neck traps lats abs obliques upper_back middle_back lower_back front_delts
  side_delts rear_delts delts deltoids rear_deltoids serratus adductors abductors
  hip_flexors shins abdominals quadriceps pectorals upper_chest lower_abs rhomboids
  trapezius latissimus_dorsi serratus_anterior levator_scapulae sternocleidomastoid
  rotator_cuff brachialis soleus spine inner_thighs groin hands wrists wrist_extensors
  wrist_flexors grip_muscles feet ankles ankle_stabilizers cardiovascular_system
  biceps_brachii anterior_deltoid pectoralis_major triceps_brachii rectus_abdominis
  gastrocnemius gluteus_maximus quadriceps_femoris obliquus_externus
`.trim().split(/\s+/);
export const EQUIPMENT_IDS = `
  barbell dumbbell cable machine bodyweight kettlebell smith_machine other body_only
  body_weight kettlebells bands band resistance_band medicine_ball exercise_ball
  stability_ball bosu_ball foam_roll roller wheel_roller e_z_curl_bar ez_barbell
  olympic_barbell trap_bar leverage_machine sled_machine elliptical_machine skierg_machine
  stepmill_machine stationary_bike upper_body_ergometer assisted weighted hammer rope tire
  none
`.trim().split(/\s+/);
const nameLabel = (ids, section, name, t) => {
  const id = String(name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  return ids.includes(id) ? t(`training.${section}.${id}`) : name;
};

/** A name the app doesn't know (one you typed) shows as it is. */
export const muscleLabel = (name, t) => nameLabel(MUSCLE_IDS, 'muscles', name, t);
export const equipmentLabel = (name, t) => nameLabel(EQUIPMENT_IDS, 'equipment', name, t);
