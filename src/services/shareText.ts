import { Share } from "@capacitor/share";

export type ShareResult = "shared" | "canceled" | "copied" | "failed";

/**
 * Opens the system share sheet. Android WebViews have no navigator.share, so
 * this goes through the native plugin, which uses navigator.share on the web.
 * Copies the text only where no share sheet is available.
 */
export const shareText = async (
  title: string,
  text: string,
): Promise<ShareResult> => {
  try {
    if ((await Share.canShare()).value) {
      await Share.share({ title, text, dialogTitle: title });
      return "shared";
    }
  } catch (error) {
    // Closing the sheet is reported as an error on both Android and the web
    const { name, message } = error as Error;
    if (name === "AbortError" || /cancel/i.test(message ?? "")) {
      return "canceled";
    }
    console.error("Could not open the share sheet:", error);
  }

  try {
    await navigator.clipboard.writeText(text);
    return "copied";
  } catch {
    return "failed";
  }
};
