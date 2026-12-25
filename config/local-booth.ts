/**
 * The booth without a server (/booth, D155). It reads no staff settings, so what staff can switch
 * on the event booth is fixed here: the same answers a fresh event starts with.
 *
 *   on    colour looks (the guest chooses on the photo choice screen)
 *   off   skin retouch, backgrounds, camera engine (each starts off on a fresh event too)
 *   none  wall question, phone photos, staff help, public wall, automatic check: they need a server
 *
 * "paused" is how the booth already says "no wall question": four steps, straight to the last
 * screen.
 */
export const LOCAL_BOOTH = {
  initialPhotoLooks: true,
  skinRetouch: "off",
  initialVirtualBackdrop: false,
  initialMobileUpload: false,
  initialWallSubmissions: "paused",
  initialWallPublic: false,
  initialAiReview: false,
  staffHelp: false,
} as const;
