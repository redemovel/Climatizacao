// Service worker dos avisos no telemóvel (Firebase Cloud Messaging).
// Mostra a notificação quando a app está fechada; ao tocar, abre a conversa (fcm_options.link).
importScripts('https://www.gstatic.com/firebasejs/12.19.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/12.19.0/firebase-messaging-compat.js');
firebase.initializeApp({
  apiKey: 'AIzaSyDFAu5HWTkNOMX79TGbk14HJ-37wywVUyA',
  authDomain: 'climatizacao-c482a.firebaseapp.com',
  projectId: 'climatizacao-c482a',
  storageBucket: 'climatizacao-c482a.firebasestorage.app',
  messagingSenderId: '31045556625',
  appId: '1:31045556625:web:a03ccd9fe4d2b141542230',
});
firebase.messaging();
