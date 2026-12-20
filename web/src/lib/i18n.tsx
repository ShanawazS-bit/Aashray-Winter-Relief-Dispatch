import { createContext, useContext, useMemo, useSyncExternalStore, type ReactNode } from 'react';

/**
 * English / Hindi for citizen & volunteer chrome. Static text only, no translation service.
 * Keyed by the English text, so a string without a Hindi entry falls back to English.
 * Never use Devanagari digits (0-9 only) so tel: numbers and codes stay readable.
 */
export type Lang = 'en' | 'hi';
const KEY = 'wrd.lang';
const listeners = new Set<() => void>();

export function getLang(): Lang {
  try {
    return localStorage.getItem(KEY) === 'hi' ? 'hi' : 'en';
  } catch {
    return 'en';
  }
}

export function setLang(lang: Lang) {
  try {
    localStorage.setItem(KEY, lang);
  } catch {
    /* private mode: the choice lasts for this page only */
  }
  document.documentElement.lang = lang;
  listeners.forEach((f) => f());
}

export function useLang(): Lang {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    getLang,
    () => 'en',
  );
}

export const translate = (lang: Lang, en: string) => (lang === 'hi' ? (HI[en] ?? en) : en);

export function useT() {
  const lang = useLang();
  return (en: string) => translate(lang, en);
}

interface I18nContextValue {
  lang: Lang;
  setLang: (lang: Lang) => void;
  toggleLang: () => void;
  t: (en: string) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const lang = useLang();
  const value = useMemo<I18nContextValue>(
    () => ({
      lang,
      setLang,
      toggleLang: () => setLang(lang === 'en' ? 'hi' : 'en'),
      t: (en: string) => translate(lang, en),
    }),
    [lang],
  );
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  const lang = useLang();
  return (
    ctx ?? {
      lang,
      setLang,
      toggleLang: () => setLang(lang === 'en' ? 'hi' : 'en'),
      t: (en: string) => translate(lang, en),
    }
  );
}

export const HI: Record<string, string> = {
  // Navigation & Chrome
  Home: 'होम',
  Map: 'नक्शा',
  Track: 'ट्रैक',
  Helplines: 'हेल्पलाइन',
  Alerts: 'अलर्ट',
  Active: 'सक्रिय',
  Shelters: 'रैन बसेरे',
  Trusted: 'स्वीकृत',
  'Volunteer Login': 'वॉलिंटियर लॉगिन',
  'Staff Login': 'स्टाफ़ लॉगिन',
  'Sample shelters (demo data)': 'नमूना रैन बसेरे (डेमो डेटा)',
  'Cancel this report': 'यह रिपोर्ट रद्द करें',
  'Cancel this report?': 'यह रिपोर्ट रद्द करें?',
  'Cancel this report? Only do this if it was sent by mistake or the person has left.': 'यह रिपोर्ट रद्द करें? केवल तभी करें जब यह गलती से भेजी गई हो या व्यक्ति वहाँ से चला गया हो।',
  'Yes, cancel it': 'हाँ, रद्द करें',
  'Keep it open': 'इसे खुला रखें',
  'Cancelling…': 'रद्द हो रही है…',
  'Report cancelled. Thank you for letting us know.': 'रिपोर्ट रद्द हो गई। बताने के लिए धन्यवाद।',
  'Closed • Photo deleted for privacy': 'बंद • निजता के लिए फ़ोटो हटाई गई',
  'Protected by Privacy Blur': 'निजता ब्लर से सुरक्षित',
  '[DEMO] Nothing was sent': '[डेमो] कुछ नहीं भेजा गया',
  'Donations are not collected yet. This page only shows how it will look.': 'दान अभी लिए नहीं जा रहे। यह पेज केवल दिखाता है कि यह कैसा दिखेगा।',
  'Sample data for the demo: these shelters and counts are not real.': 'डेमो के लिए नमूना डेटा: ये रैन बसेरे और संख्याएँ असली नहीं हैं।',
  'Sign out': 'साइन आउट',
  'ON-DUTY': 'ड्यूटी पर',
  'BUDDY TEAM': 'साथी टीम',
  'DEV MODE': 'डेव मोड',
  'Role:': 'भूमिका:',
  'Report Someone in the Cold': 'ठंड में बाहर किसी की रिपोर्ट करें',
  'Answer 4 quick taps': '4 आसान सवालों के जवाब दें',
  'Automatic GPS': 'अपने-आप GPS लोकेशन',
  '412 blankets delivered this week': 'इस सप्ताह 412 कंबल पहुँचाए गए',
  '24 shelters active': '24 रैन बसेरे सक्रिय',
  'Donate Blanket / Clothes': 'कंबल / कपड़े दान करें',
  'Sponsor a Meal': 'भोजन प्रायोजित करें',
  'Breakfast / Lunch / Dinner': 'नाश्ता / दोपहर / रात का भोजन',
  'Report Leftover Wedding Food': 'बचा हुआ भोजन साझा करें',
  'Slots for volunteer pickup': 'स्वयंसेवक पिकअप के लिए स्लॉट',
  'Shelters & Wishlist': 'रैन बसेरे और ज़रूरतें',
  'Live bed counts & drop-offs': 'बेड संख्या और ड्रॉप-ऑफ़ स्थान',
  'Donor Leaderboard (Opt-In)': 'दानदाता लीडरबोर्ड (स्वैच्छिक)',
  'View All →': 'सभी देखें →',
  'Not an emergency service. Tap Helplines for medical or child emergencies.':
    'यह आपातकालीन सेवा नहीं है। मेडिकल या बाल आपातकाल के लिए हेल्पलाइन टैप करें।',
  'Demo mode — fake data & mock OTP. No AI makes decisions.':
    'डेमो मोड — नकली डेटा और मॉक OTP। कोई AI निर्णय नहीं लेता।',
  'Emergency (Police / Fire / Ambulance)': 'आपातकालीन (पुलिस / दमकल / एम्बुलेंस)',
  "Women's Helpline": 'महिला हेल्पलाइन',
  Medical: 'चिकित्सा सहायता',
  'Signed in': 'साइन इन है',
  // 3-Step Report Sheet
  'STEP 1 OF 3 • CAPTURE SITUATION': 'चरण 1 / 3 • स्थिति कैप्चर करें',
  'STEP 2 OF 3 • QUICK TAPS': 'चरण 2 / 3 • त्वरित विवरण',
  'STEP 3 OF 3 • CONFIRMATION': 'चरण 3 / 3 • पुष्टि',
  'Tap the shutter or gallery icon below to capture': 'फ़ोटो लेने के लिए नीचे कैमरा या गैलरी टैप करें',
  'Starting camera…': 'कैमरा शुरू हो रहा है…',
  'GPS UNAVAILABLE — TAP RETRY': 'GPS उपलब्ध नहीं — पुनः प्रयास करें',
  'LOCATING GPS…': 'GPS खोजा जा रहा है…',
  'GPS blocked on this device.': 'इस डिवाइस पर GPS बंद है।',
  'Use Demo GPS (Ranchi)': 'डेमो GPS उपयोग करें (रांची)',
  'Emergency? Call 112': 'आपातकाल? 112 पर कॉल करें',
  'Photograph the surroundings or blankets, not faces.': 'चेहरों की नहीं, आसपास की जगह या कंबल की फ़ोटो लें।',
  'Choose from gallery': 'गैलरी से चुनें',
  'NEXT: QUICK TAPS →': 'आगे: त्वरित विवरण →',
  'QUICK SITUATIONAL TAPS:': 'त्वरित स्थिति विवरण:',
  'People Count:': 'लोगों की संख्या:',
  'Children / Elderly': 'बच्चे / बुज़ुर्ग',
  'No Cover': 'कंबल नहीं',
  'Wet Clothes': 'गीले कपड़े',
  'Appears Unresponsive': 'कोई प्रतिक्रिया नहीं दे रहा',
  'Landmark note... (e.g. near bus shelter, corner shop)': 'पहचान की जगह... (जैसे बस शेल्टर, कोने की दुकान के पास)',
  'Children / in danger?': 'बच्चे / खतरे में?',
  'SUBMIT REPORT →': 'रिपोर्ट भेजें →',
  RECEIVED: 'प्राप्त हुआ',
  'EMERGENCY HELPLINES': 'आपातकालीन हेल्पलाइन',
  Police: 'पुलिस',
  'Status:': 'स्थिति:',
  'Received & Deduplicating • Pending Dispatch': 'प्राप्त और सत्यापित • डिस्पैच की प्रतीक्षा में',
  'TRACK MY REPORT →': 'मेरी रिपोर्ट ट्रैक करें →',
  // Support Winter Relief, Track & Status
  'blankets delivered this week': 'कंबल इस सप्ताह पहुँचाए गए',
  'Support Winter Relief': 'शीतकालीन सहायता दान करें',
  'FULL NAME': 'पूरा नाम',
  'PHONE NUMBER': 'फ़ोन नंबर',
  'DONATE ITEM': 'दान वस्तु चुनें',
  'Blanket / Clothes': 'कंबल / कपड़े',
  'Quantity:': 'मात्रा:',
  'Warm Blankets': 'गर्म कंबल',
  'Sponsored Meals': 'प्रायोजित भोजन',
  'Name is remembered for future tracking.': 'भविष्य की ट्रैकिंग के लिए नाम याद रखा जाता है।',
  'SUBMIT DONATION': 'दान सबमिट करें',
  'Every donation matched directly to shelter needs': 'प्रत्येक दान सीधे रैन बसेरे की ज़रूरत से जोड़ा जाता है',
  'Track My Donation': 'मेरा दान ट्रैक करें',
  VERIFICATION: 'सत्यापन',
  'Enter Mock OTP': 'मॉक OTP दर्ज करें',
  'Any code works • Demo mode': 'कोई भी कोड काम करता है • डेमो मोड',
  VERIFY: 'सत्यापित करें',
  'Demo mode — No real SMS sent': 'डेमो मोड — कोई वास्तविक SMS नहीं भेजा गया',
  'Status & Proof': 'स्थिति और प्रमाण',
  'PROOF OF DELIVERY': 'डिलीवरी का प्रमाण',
  'Delivered • Photo Blurred for Privacy': 'पहुँचाया गया • गोपनीयता के लिए फ़ोटो धुंधली है',
  'Protected by Privacy Blur • Pending Delivery': 'गोपनीयता धुंधलेपन से सुरक्षित • डिलीवरी लंबित',
  'POINTS & BADGES': 'अंक और बैज',
  'SHARE MY IMPACT': 'मेरा योगदान साझा करें',
  'DEMO DONATIONS': 'डेमो दान',
  View: 'देखें',
  'No citizen reports saved on this device yet.': 'इस डिवाइस पर अभी कोई नागरिक रिपोर्ट सेव नहीं है।',
  // Emergency banner
  Call: 'कॉल करें',
  'If someone is unresponsive, injured or in danger, call now. This app is not an emergency service.':
    'अगर कोई कुछ बोल नहीं रहा, घायल है या खतरे में है, तो अभी कॉल करें। यह ऐप आपातकालीन सेवा नहीं है।',
  // Report
  'Someone sleeping out in the cold?': 'कोई ठंड में बाहर सो रहा है?',
  'Send a photo and your location. Volunteers nearby can bring a blanket or a shelter bed. Faces are blurred before anyone sees the photo.':
    'फ़ोटो और अपनी लोकेशन भेजें। पास के स्वयंसेवक कंबल पहुँचा सकते हैं या रैन बसेरे में जगह दिला सकते हैं। किसी के देखने से पहले फ़ोटो में चेहरे धुंधले कर दिए जाते हैं।',
  '1. Photo': '1. फ़ोटो',
  'Take photo': 'फ़ोटो लें',
  Retake: 'फिर से लें',
  'Your photo (only a blurred copy is ever shown to anyone)': 'आपकी फ़ोटो (किसी को भी केवल धुंधली कॉपी दिखाई जाती है)',
  'Photograph the surroundings or blankets, not faces. Keep your distance and ask first if the person is awake.':
    'चेहरों की नहीं, आसपास की जगह या कंबल की फ़ोटो लें। दूरी बनाए रखें, और अगर व्यक्ति जाग रहा हो तो पहले पूछ लें।',
  '2. Location': '2. लोकेशन',
  'Use my location': 'मेरी लोकेशन लें',
  'Location captured.': 'लोकेशन मिल गई।',
  '3. What you can see': '3. आपको क्या दिख रहा है',
  'How many people?': 'कितने लोग हैं?',
  'One fewer person': 'एक व्यक्ति कम',
  'One more person': 'एक व्यक्ति और',
  'No blanket or warm cover': 'कंबल या गर्म कपड़ा नहीं है',
  'Wet clothes': 'कपड़े गीले हैं',
  'An elderly person': 'कोई बुज़ुर्ग है',
  'Not responding, or injured': 'कुछ बोल नहीं रहा, या घायल है',
  'Call now:': 'अभी कॉल करें:',
  'A coordinator also sees this at once.': 'कोऑर्डिनेटर भी इसे तुरंत देखते हैं।',
  'Landmark (optional)': 'पहचान की जगह (वैकल्पिक)',
  'Near the bus stand gate': 'बस स्टैंड गेट के पास',
  'A child may be involved, or something feels wrong (for example, someone being controlled)':
    'कोई बच्चा शामिल हो सकता है, या कुछ गड़बड़ लग रहा है (जैसे किसी पर कोई और नियंत्रण कर रहा हो)',
  'This goes straight to a coordinator, not to volunteers. You can also call:':
    'यह सीधे कोऑर्डिनेटर के पास जाता है, स्वयंसेवकों के पास नहीं। आप यहाँ भी कॉल कर सकते हैं:',
  Childline: 'चाइल्डलाइन',
  or: 'या',
  'Please take a new photo now, not one from your gallery.': 'कृपया अभी नई फ़ोटो लें, गैलरी से नहीं।',
  'Could not read that photo. Try again.': 'यह फ़ोटो पढ़ी नहीं जा सकी। फिर से कोशिश करें।',
  'Location is not available on this device.': 'इस डिवाइस पर लोकेशन उपलब्ध नहीं है।',
  'We need your location to send help to the right place. Allow location and try again.':
    'सही जगह मदद भेजने के लिए हमें आपकी लोकेशन चाहिए। लोकेशन की अनुमति दें और फिर से कोशिश करें।',
  'Sending…': 'भेजा जा रहा है…',
  'Send report': 'रिपोर्ट भेजें',
  'You will only see whether help is on the way. Nobody can use this app to find where a person is.':
    'आपको केवल यह दिखेगा कि मदद आ रही है या नहीं। कोई भी इस ऐप से यह पता नहीं लगा सकता कि कोई व्यक्ति कहाँ है।',
  'Your recent reports': 'आपकी हाल की रिपोर्ट',
  'Report from': 'रिपोर्ट, समय',
  'Volunteer, coordinator or shelter staff? Sign in': 'स्वयंसेवक, कोऑर्डिनेटर या रैन बसेरा स्टाफ़? साइन इन करें',
  // Status
  'Your report': 'आपकी रिपोर्ट',
  'We could not find this report on this device.': 'इस डिवाइस पर यह रिपोर्ट नहीं मिली।',
  'Saved on your phone. It will send automatically when you are back online.': 'आपके फ़ोन में सेव है। इंटरनेट वापस आते ही यह अपने-आप भेज दी जाएगी।',
  Received: 'प्राप्त',
  Assigned: 'टीम तय',
  Resolved: 'पूरा हुआ',
  'You will not see who is helping or where. That keeps everyone safe.': 'आपको यह नहीं दिखेगा कि कौन और कहाँ मदद कर रहा है। इससे सभी सुरक्षित रहते हैं।',
  Back: 'वापस',
  // Status messages from the server (services/src/lib/states.ts), matched exactly
  'Report logged. If others nearby have already reported, your update boosts priority.':
    'रिपोर्ट दर्ज हो गई। अगर आसपास के दूसरे लोग पहले ही रिपोर्ट कर चुके हैं, तो आपकी जानकारी से इसकी प्राथमिकता बढ़ जाती है।',
  'Still looking for help. If anyone is in danger, call 112.': 'अभी भी मदद ढूँढी जा रही है। अगर कोई खतरे में है, तो 112 पर कॉल करें।',
  'A volunteer team is on the way.': 'स्वयंसेवकों की टीम रास्ते में है।',
  'This report has been closed. Thank you for caring.': 'यह रिपोर्ट बंद कर दी गई है। परवाह करने के लिए धन्यवाद।',
};

/** The switch shows the other language in its own script. */
export function LangToggle({ className = 'nb-pill' }: { className?: string }) {
  const { lang, toggleLang } = useI18n();
  return (
    <button
      type="button"
      className={className}
      lang={lang === 'en' ? 'hi' : 'en'}
      aria-label={lang === 'en' ? 'हिन्दी में देखें' : 'View in English'}
      onClick={toggleLang}
    >
      {lang === 'en' ? 'EN / हिं' : 'हिं / EN'}
    </button>
  );
}
