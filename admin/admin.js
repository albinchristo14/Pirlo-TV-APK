const match = document.querySelector('#match');
const search = document.querySelector('#match-search');
const preview = document.querySelector('#match-preview');
const title = document.querySelector('#alert-title');
const body = document.querySelector('#alert-body');
const audience = document.querySelector('#audience');
const featuredList = document.querySelector('#featured-options');

if (featuredList) {
    const searchInput = document.querySelector('#featured-search');
    const count = document.querySelector('#featured-count');
    const emptyList = document.querySelector('#no-featured-results');
    const rows = [...featuredList.querySelectorAll('.featured-row')];
    const choices = rows.map(row => row.querySelector('input'));
    const updateCount = () => {
        count.textContent = choices.filter(choice => choice.checked).length + ' selected';
    };
    searchInput.addEventListener('input', () => {
        const query = searchInput.value.trim().toLocaleLowerCase();
        rows.forEach(row => { row.hidden = !row.textContent.toLocaleLowerCase().includes(query); });
        emptyList.hidden = rows.some(row => !row.hidden);
    });
    featuredList.addEventListener('change', updateCount);
    document.querySelector('#clear-featured').addEventListener('click', () => {
        choices.forEach(choice => { choice.checked = false; });
        updateCount();
    });
}

if (match && search) {
    const empty = match.options[0];
    const options = [...match.options].slice(1);
    search.addEventListener('input', () => {
        const query = search.value.trim().toLocaleLowerCase();
        const selected = match.selectedOptions[0];
        match.replaceChildren(empty, ...options.filter(option =>
            option === selected || option.textContent.toLocaleLowerCase().includes(query)));
        if (selected) match.value = selected.value;
    });
    match.addEventListener('change', () => {
        const selected = match.selectedOptions[0];
        if (!selected?.value) {
            preview.textContent = '';
            return;
        }
        preview.textContent = [selected.dataset.title, selected.dataset.detail].filter(Boolean).join(' · ');
        if (title) title.value = selected.dataset.title.slice(0, title.maxLength);
        if (body) body.value = selected.dataset.detail.slice(0, body.maxLength);
    });
}

const manageSearch = document.querySelector('#manage-search');
if (manageSearch) {
    const group = document.querySelector('#manage-group');
    const status = document.querySelector('#manage-status');
    const records = [...document.querySelectorAll('.record')];
    const filterRecords = () => {
        const q = manageSearch.value.trim().toLocaleLowerCase();
        const g = group.value, s = status.value;
        records.forEach(record => {
            record.hidden = !(record.textContent.toLocaleLowerCase().includes(q)
                && (!g || record.dataset.group === g)
                && (!s || (s === 'edited' && record.dataset.edited === '1')
                    || (s === 'hidden' && record.dataset.hidden === '1')
                    || (s === 'source' && record.dataset.source === '0')));
        });
    };
    manageSearch.addEventListener('input', filterRecords);
    group.addEventListener('change', filterRecords);
    status.addEventListener('change', filterRecords);
}

if (audience) {
    const device = document.querySelector('#device-field');
    const token = document.querySelector('#device-token');
    const broadcast = document.querySelector('#broadcast-field');
    const checkbox = broadcast.querySelector('input');
    function syncAudience() {
        const test = audience.value === 'test';
        device.hidden = token.disabled = !test;
        broadcast.hidden = checkbox.disabled = test;
        checkbox.required = !test;
        if (test) checkbox.checked = false;
    }
    audience.addEventListener('change', syncAudience);
    syncAudience();
}
