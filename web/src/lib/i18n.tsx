import { useSyncExternalStore } from 'react';

/**
 * English / Hindi for the citizen pages (from Aashray v3). Static text only, no translation service.
 * Keyed by the English text, so a string without a Hindi entry falls back to English.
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

export const HI: Record<string, string> = {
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
export function LangToggle() {
  const lang = useLang();
  return (
    <button type="button" className="secondary lang" lang={lang === 'en' ? 'hi' : 'en'} aria-label={lang === 'en' ? 'हिन्दी में देखें' : 'View in English'} onClick={() => setLang(lang === 'en' ? 'hi' : 'en')}>
      {lang === 'en' ? 'हिन्दी' : 'English'}
    </button>
  );
}
