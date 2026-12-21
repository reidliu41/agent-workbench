export function openLibrary() {
  const opening = indexedDB.open("aw-learn-v1", 1);
  opening.onupgradeneeded = () => {
    opening.result.createObjectStore("lessons");
    opening.result.createObjectStore("rooms");
  };
  return opening;
}
