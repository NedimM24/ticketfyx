for (const select of document.querySelectorAll('form.dropdown select')) {
    select.addEventListener('change', () => select.form.submit());
}
