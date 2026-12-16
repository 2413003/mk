/* Settings for MK Beta, the front page. Each service has its own config.js in its folder. */
window.MK = {

  name: 'MK Beta',

  /* The first line of the email a person sends when they join. */
  ask: 'I’d like to join MK Beta.',

  /* JOINS AND FEEDBACK
     Blank = each form writes an email to the address below, ready for the person to send.
     Or paste a form service address (Formspree, a Supabase function...) and both forms post there directly, as JSON:
     service, kind ("join" or "feedback"), email, message. */
  signupUrl: '',

  /* Contact address, scrambled the same way as on mkchess.co.uk and mkmath.co.uk so spam bots can't read it. */
  mail: '6456505557545457240611070f0d0a030c05094a05074a110f'
};
