import { BadRequestException } from '@nestjs/common';
import { EmergencyContactService } from './emergency-contact.service.js';

const contact = { name: 'Ayesha Rahman', phone: '+8801812345678', relation: 'Sister' };

function setup() {
  const dataSource = { query: vi.fn() };
  return { service: new EmergencyContactService(dataSource as never), dataSource };
}

describe('EmergencyContactService', () => {
  it('reads the contact, or null when none is saved', async () => {
    const { service, dataSource } = setup();
    dataSource.query.mockResolvedValueOnce([contact]).mockResolvedValueOnce([{ name: null, phone: null, relation: null }]);
    await expect(service.get(7)).resolves.toEqual(contact);
    await expect(service.get(7)).resolves.toBeNull();
    expect(dataSource.query.mock.calls[0][1]).toEqual([7]);
  });

  it('saves a contact, the relation being optional', async () => {
    const { service, dataSource } = setup();
    dataSource.query.mockResolvedValueOnce([[{ ...contact, relation: null }], 1]);
    await expect(service.set(7, { name: 'Ayesha Rahman', phone: '+8801812345678' })).resolves.toEqual({
      ...contact,
      relation: null,
    });
    const [sql, params] = dataSource.query.mock.calls[0];
    expect(sql).toContain('WHERE id = $1 AND phone <> $3');
    expect(params).toEqual([7, 'Ayesha Rahman', '+8801812345678', null]);
  });

  it('refuses the user\'s own phone', async () => {
    const { service, dataSource } = setup();
    dataSource.query.mockResolvedValueOnce([[], 0]);
    await expect(service.set(7, contact)).rejects.toThrow(
      new BadRequestException('Your emergency contact must be someone else: not your own phone'),
    );
  });

  it('says whether there was a contact to remove', async () => {
    const { service, dataSource } = setup();
    dataSource.query.mockResolvedValueOnce([[{ id: 7 }], 1]).mockResolvedValueOnce([[], 0]);
    await expect(service.remove(7)).resolves.toEqual({ removed: true });
    await expect(service.remove(7)).resolves.toEqual({ removed: false });
  });
});
