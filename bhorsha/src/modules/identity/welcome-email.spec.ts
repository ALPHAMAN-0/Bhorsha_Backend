import { Role } from './entities/user.entity.js';
import { welcomeEmail } from './welcome-email.js';

describe('welcomeEmail', () => {
  it('greets a rider by name and points to the first booking', () => {
    const email = welcomeEmail({ fullName: 'Rahim Uddin', role: Role.RIDER });

    expect(email.subject).toBe('Welcome to Bhorsha');
    expect(email.html).toContain('Welcome to Bhorsha, Rahim Uddin');
    expect(email.html).toContain('book your first ride');
    expect(email.text).toContain('Welcome to Bhorsha, Rahim Uddin');
  });

  it('tells a driver to add a vehicle and wait for verification', () => {
    const email = welcomeEmail({ fullName: 'Sohel Rana', role: Role.DRIVER });

    expect(email.text).toContain('add your vehicle');
    expect(email.text).toContain('verified your driver profile');
  });

  it('escapes HTML in the name and keeps it on one line', () => {
    const email = welcomeEmail({ fullName: '<img src=x onerror=alert(1)>\r\nBcc: x', role: Role.RIDER });

    expect(email.html).not.toContain('<img');
    expect(email.html).toContain('&lt;img src=x onerror=alert(1)&gt; Bcc: x');
    expect(email.text.split('\n')[0]).toBe('Welcome to Bhorsha, <img src=x onerror=alert(1)> Bcc: x');
  });
});
