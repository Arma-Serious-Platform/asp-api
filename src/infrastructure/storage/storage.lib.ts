/**
 * Top-level folders inside the single S3 bucket (`S3_BUCKET`). They used to be
 * separate MinIO buckets, hence the name and the `File.bucket` column.
 */
export enum ASP_BUCKET {
  AVATARS = 'user-avatars',
  SQUADS = 'squads-logos',
  MISSION_IMAGES = 'mission-images',
  ATTACHMENTS = 'message-attachments',
  BIG_MISSIONS = 'big-missions',
  MINI_MISSIONS = 'mini-missions',
  TESTING_MISSIONS = 'testing-missions',
  SPECIALIZATION_ICONS = 'specialization-icons',
  ACHIEVEMENT_ICONS = 'achievement-icons',
  NEWS_IMAGES = 'news-images',
}
