// IMPOSTAZIONI DELL'APP: modificare solo questo file.
window.CONFIG = {
  // Per sicurezza l'indirizzo del server NON sta qui: arriva con il link di attivazione.
  SERVER_URL: '',

  // Minuti senza usare l'app dopo i quali chiede di nuovo il PIN
  MINUTI_BLOCCO: 20,

  // Dati stampati in alto su ogni rapporto PDF
  AZIENDA: {
    nome: 'Officina Gasparato C&F SRL',
    righe: [
      'Via XXV Aprile 9 - 31020 Villorba (TV)',
      'P.IVA 00208990267'
    ],
    // logo facoltativo: metti il file logo.png nella cartella e scrivi 'logo.png'
    logo: ''
  },

  // Riga aggiunta sotto i dati dell'officina, diversa per le due sezioni
  RIGA_SEZIONE: {
    P: 'Assistenza Volvo Penta Industriale',
    T: 'Assistenza Gasparato C&F SRL'
  },

  // Frase stampata sopra le firme
  TESTO_FIRMA: 'Il cliente dichiara che i lavori descritti sono stati eseguiti.'
};
