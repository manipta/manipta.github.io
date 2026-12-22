import {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { Capacitor, PluginListenerHandle } from "@capacitor/core";
import { Dialog } from "@capacitor/dialog";
import {
  AdMob,
  AdmobConsentStatus,
  BannerAdPluginEvents,
  BannerAdPosition,
  BannerAdSize,
  MaxAdContentRating,
  RewardAdPluginEvents,
} from "@capacitor-community/admob";
import {
  ADMOB_BANNER_AD_ID,
  ADMOB_REWARDED_AD_ID,
  IS_TESTING,
} from "../../constants";

const AD_LOAD_TIMEOUT_MS = 15 * 1000;

const AdsSettingsContext = createContext({
  showRewardedAd: async (): Promise<boolean> => false,
  setForceHideBanner: (() => {}) as (hide: boolean) => void,
  /** Space the banner covers at the top of the screen, in CSS pixels. */
  bannerHeight: 0,
  privacyOptionsRequired: false,
  showPrivacyOptions: async () => {},
});

export const useAdsSettings = () => useContext(AdsSettingsContext);

const withTimeout = <T,>(promise: Promise<T>, ms: number): Promise<T> => {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Ad timed out")), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
};

/** Resolves when the ad closes and rejects if it cannot show, so callers never hang. */
const showUntilDismissed = async (
  show: () => Promise<unknown>,
  dismissedEvent: string,
  failedEvent: string,
) => {
  const handles: PluginListenerHandle[] = [];
  const listen = AdMob.addListener as unknown as (
    event: string,
    callback: (info: unknown) => void,
  ) => Promise<PluginListenerHandle>;
  try {
    let onDismissed = () => {};
    let onFailed: (reason: unknown) => void = () => {};
    const finished = new Promise<void>((resolve, reject) => {
      onDismissed = resolve;
      onFailed = reject;
    });
    handles.push(await listen(dismissedEvent, () => onDismissed()));
    handles.push(await listen(failedEvent, (info) => onFailed(info)));
    // show() may settle early or never, so only its failure matters here
    show().catch(onFailed);
    await finished;
  } finally {
    handles.forEach((handle) => handle.remove());
  }
};

const AdsSettingsProvider = ({ children }: { children: ReactNode }) => {
  const [isReady, setIsReady] = useState(false);
  const [forceHideBanner, setForceHideBanner] = useState(false);
  const [loadedBannerHeight, setLoadedBannerHeight] = useState(0);
  const [privacyOptionsRequired, setPrivacyOptionsRequired] = useState(false);
  const bannerCreated = useRef(false);
  const bannerQueue = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let cancelled = false;

    // Google requires consent before showing ads in the EEA, UK and Switzerland
    const mayRequestAds = async () => {
      try {
        let info = await AdMob.requestConsentInfo({
          tagForUnderAgeOfConsent: true,
        });
        if (
          info.isConsentFormAvailable &&
          info.status === AdmobConsentStatus.REQUIRED
        ) {
          info = await AdMob.showConsentForm();
        }
        if (!cancelled) {
          setPrivacyOptionsRequired(
            // The plugin does not export this enum
            String(info.privacyOptionsRequirementStatus) === "REQUIRED",
          );
        }
        return info.canRequestAds;
      } catch (e) {
        // Offline, or no consent message has been set up in AdMob
        console.warn("Consent check unavailable", e);
        return true;
      }
    };

    const start = async () => {
      if (cancelled || !(await mayRequestAds()) || cancelled) return;
      // The Play listing targets all ages, including under 13, and the app does not ask
      // for age. The Families Policy then requires child-safe ads for everyone.
      await AdMob.initialize({
        tagForChildDirectedTreatment: true,
        maxAdContentRating: MaxAdContentRating.General,
      });
      if (!cancelled) setIsReady(true);
    };
    start().catch((e) => console.error("AdMob init error", e));

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!isReady) return;
    const handle = AdMob.addListener(
      BannerAdPluginEvents.SizeChanged,
      ({ height }) => setLoadedBannerHeight(height),
    );
    return () => {
      handle.then((h) => h.remove());
    };
  }, [isReady]);

  useEffect(() => {
    if (!isReady) return;
    // One at a time: quick open/close of a menu must not reorder show and hide
    bannerQueue.current = bannerQueue.current
      .then(async () => {
        if (forceHideBanner) {
          if (bannerCreated.current) await AdMob.hideBanner();
        } else if (bannerCreated.current) {
          await AdMob.resumeBanner();
        } else {
          await AdMob.showBanner({
            adId: ADMOB_BANNER_AD_ID,
            adSize: BannerAdSize.BANNER,
            position: BannerAdPosition.TOP_CENTER,
            margin: 0,
            isTesting: IS_TESTING,
          });
          bannerCreated.current = true;
        }
      })
      .catch((e) => console.warn("Banner error", e));
  }, [isReady, forceHideBanner]);

  const showRewardedAd = useCallback(async (): Promise<boolean> => {
    if (!Capacitor.isNativePlatform()) return true;
    let rewarded = false;
    let rewardListener: PluginListenerHandle | undefined;
    try {
      if (!isReady) throw new Error("Ads are not ready");
      await withTimeout(
        AdMob.prepareRewardVideoAd({
          adId: ADMOB_REWARDED_AD_ID,
          isTesting: IS_TESTING,
        }),
        AD_LOAD_TIMEOUT_MS,
      );
      rewardListener = await AdMob.addListener(
        RewardAdPluginEvents.Rewarded,
        () => {
          rewarded = true;
        },
      );
      await showUntilDismissed(
        () => AdMob.showRewardVideoAd(),
        RewardAdPluginEvents.Dismissed,
        RewardAdPluginEvents.FailedToShow,
      );
    } catch (e) {
      console.warn("Rewarded ad unavailable", e);
      return true; // Never lock a feature behind an ad that could not load
    } finally {
      rewardListener?.remove();
    }
    if (!rewarded) {
      await Dialog.alert({
        title: "Ad closed early",
        message: "Watch the full ad to unlock this.",
      });
    }
    return rewarded;
  }, [isReady]);

  const showPrivacyOptions = useCallback(async () => {
    try {
      await AdMob.showPrivacyOptionsForm();
    } catch (e) {
      console.warn("Privacy options unavailable", e);
    }
  }, []);

  return (
    <AdsSettingsContext.Provider
      value={{
        showRewardedAd,
        setForceHideBanner,
        bannerHeight: forceHideBanner ? 0 : loadedBannerHeight,
        privacyOptionsRequired,
        showPrivacyOptions,
      }}
    >
      {children}
    </AdsSettingsContext.Provider>
  );
};

export default AdsSettingsProvider;
